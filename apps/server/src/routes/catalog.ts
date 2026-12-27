import fs from "node:fs/promises";
import path from "node:path";
import { randomInt, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { buildFolderIndex } from "../lib/folder-index.js";
import { sampleIds } from "../lib/random-sample.js";
import { filesQuerySchema, tagsFromFilename } from "@videocat/shared";
import { isProtectedFolderUnlocked, requireWebAuth } from "../lib/auth.js";
import { env } from "../lib/env.js";
import { prisma } from "../lib/prisma.js";
import { finalizeDeletion } from "../lib/deletion-history.js";
import { cachedJson } from "../lib/catalog-cache.js";
import { escapeLikePattern, facetFiles, hiddenRootFolders, placedFiles, protectedPathSql, visibleFilesSql } from "../lib/catalog-rows.js";
import { duplicateGroups } from "../lib/duplicate-groups.js";
import { compareDuplicateCandidates, countPendingDuplicateGroups, findDuplicateGroups, type DetectedDuplicateGroup, type DuplicateCandidate } from "../lib/duplicate-detection.js";
import { disksByAgentIdentifiers } from "../lib/disk-identifiers.js";
import { unfinishedStates } from "../lib/transfer-states.js";
import { closeFinishedJob } from "./transfers.js";
import { buildFolderGroups, buildFolderSubtree, normalizeFolderName } from "../lib/folder-groups.js";
import { recommendDuplicateDrives } from "../lib/duplicate-drive-recommendations.js";
import { currentProtectedPatterns, hiddenDetail, hiddenFolderLabel, isProtectedPath, maskProtectedActions, pathSegments } from "../lib/protected-paths.js";
import { serializeDisk, serializeFile } from "../lib/serialize.js";
import { recordAction, requestIdempotencyKey, runIdempotentAction } from "../lib/action-audit.js";
import { groupAuditErrors, toCsv } from "../lib/audit-report.js";
import { folderTreeLevel } from "../lib/folder-tree.js";
import { bucketDeletionRequestKey } from "../lib/bucket-deletions.js";
import { readProblemWhere } from "../lib/read-problems.js";
import { healthSummary } from "../lib/disk-health.js";
import { diskFreshnessLimits } from "../lib/disk-freshness.js";

function parseBigInt(value: number | undefined): bigint | undefined {
  return value == null ? undefined : BigInt(Math.floor(value));
}

const fileParamsSchema = z.object({ id: z.string().uuid() });
const facetsQuerySchema = z.object({
  diskIds: z.string().max(4000).optional()
});
const diskIdsQuerySchema = z.object({
  diskIds: z.string().max(4000).optional()
});
const reviewNextQuerySchema = diskIdsQuerySchema.extend({
  excludeId: z.string().uuid().optional()
});
const foldersQuerySchema = z.object({
  diskIds: z.string().max(4000).optional(),
  // «Videos privados»: only the protected folders (empty until the PIN or the fingerprint unlocked them).
  protected: z.enum(["1", "0"]).optional()
});
const shufflePlaybackSchema = z.object({
  count: z.number().int().min(1).max(100).default(10),
  // What the queue holds already: none of them comes again.
  excludeIds: z.array(z.string().uuid()).max(2000).default([])
});
// The grid's filters and order, without its page: where the player picks the next or a random
// video when it was opened from the grid. With none, the whole catalog.
const playbackScopeSchema = filesQuerySchema.omit({ page: true, pageSize: true });
const randomPlaybackQuerySchema = playbackScopeSchema.extend({
  excludeId: z.string().uuid().optional()
});
const nextPlaybackQuerySchema = playbackScopeSchema.extend({
  currentId: z.string().uuid(),
  direction: z.enum(["1", "-1"]).default("1")
});
const categoryKeySchema = z.string().min(1).max(40).regex(/^[a-z0-9_-]+$/);
const curationStatusSchema = z.union([z.literal("none"), categoryKeySchema]);
const fileCategoryToggleSchema = z.object({
  enabled: z.boolean()
});
const fileBatchCategorySchema = z.object({
  fileIds: z.array(z.string().uuid()).min(1).max(500),
  enabled: z.boolean()
});
const downloadQueueSchema = z.object({
  fileIds: z.array(z.string().uuid()).min(1).max(500)
});
const thumbnailRegenerationSchema = z.object({
  fileIds: z.array(z.string().uuid()).min(1).max(500)
});
const downloadQueueRemoveSchema = z.object({
  queueIds: z.array(z.string().uuid()).min(1).max(500)
});
const randomDownloadSchema = z.object({
  diskIds: z.array(z.string().uuid()).min(1).max(100),
  targetGb: z.number().positive().max(500),
  folders: z.array(z.string().trim().min(1).max(1000)).max(100).default([])
});
const downloadPauseSchema = z.object({
  paused: z.boolean()
});
const deletionHistoryQuerySchema = z.object({
  limit: z.coerce.number().int().min(20).max(500).default(200)
});
const actionAuditQuerySchema = z.object({
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  action: z.string().trim().min(1).max(80).optional(),
  status: z.enum(["started", "succeeded", "failed"]).optional(),
  q: z.string().trim().min(1).max(200).optional(),
  sinceDays: z.coerce.number().int().min(1).max(3650).optional()
});
const auditErrorsQuerySchema = diskIdsQuerySchema.extend({
  q: z.string().trim().min(1).max(200).optional(),
  category: z.string().trim().min(1).max(80).optional(),
  phase: z.string().trim().min(1).max(80).optional(),
  sinceDays: z.coerce.number().int().min(1).max(3650).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(300),
  cursor: z.string().uuid().optional(),
  grouped: z.enum(["true", "false"]).optional()
});
const auditExportQuerySchema = auditErrorsQuerySchema.extend({
  type: z.enum(["errors", "actions"]),
  action: z.string().trim().min(1).max(80).optional(),
  status: z.enum(["started", "succeeded", "failed"]).optional()
});
const folderTreeQuerySchema = diskIdsQuerySchema.extend({
  prefix: z.string().max(2000).optional()
});
const folderGroupExclusionsKey = "folder_group_exclusions";
const folderGroupExclusionsSchema = z.object({
  names: z.array(z.string().trim().min(1).max(255)).max(500)
});
const folderLocationsSchema = z.array(z.object({
  d: z.string().uuid(),
  p: z.string().trim().min(1).max(2000)
})).min(1).max(100);
const maximumAuditGroupingRows = 5_000;
const maximumAuditExportRows = 10_000;

function sinceDate(days: number | undefined): Date | undefined {
  return days ? new Date(Date.now() - days * 86_400_000) : undefined;
}

// Searching the audit without the PIN must not confirm a hidden name: entries that name a protected
// folder are left out of the results (without a search they show with their details hidden).
function withoutProtected<Field extends string>(fields: Field[]): Array<Record<string, unknown>> {
  return currentProtectedPatterns().flatMap((pattern) => fields.map((field) => ({
    OR: [{ [field]: null }, { NOT: { [field]: { contains: pattern, mode: "insensitive" } } }]
  })));
}

function auditErrorWhere(query: z.infer<typeof auditErrorsQuerySchema>, unlocked: boolean): Prisma.AgentErrorWhereInput {
  const diskIds = commaList(query.diskIds);
  const since = sinceDate(query.sinceDays);
  return {
    ...(diskIds.length > 0 ? { diskId: { in: diskIds } } : {}),
    ...(query.category ? { category: query.category } : {}),
    ...(query.phase ? { phase: query.phase } : {}),
    ...(since ? { createdAt: { gte: since } } : {}),
    ...(query.q ? {
      OR: [
        { message: { contains: query.q, mode: "insensitive" } },
        { relativePath: { contains: query.q, mode: "insensitive" } },
        { code: { contains: query.q, mode: "insensitive" } }
      ],
      ...(unlocked ? {} : { AND: [...withoutProtected(["relativePath", "absolutePath"]), ...currentProtectedPatterns().map((pattern) => ({ NOT: { message: { contains: pattern, mode: "insensitive" as const } } }))] })
    } : {})
  };
}

function actionAuditWhere(query: { action?: string; status?: string; q?: string; sinceDays?: number }, unlocked: boolean): Prisma.ActionAuditWhereInput {
  const since = sinceDate(query.sinceDays);
  return {
    ...(query.action ? { action: query.action } : {}),
    ...(query.status ? { status: query.status } : {}),
    ...(since ? { createdAt: { gte: since } } : {}),
    ...(query.q ? {
      OR: [
        { action: { contains: query.q, mode: "insensitive" } },
        { target: { contains: query.q, mode: "insensitive" } },
        { errorMessage: { contains: query.q, mode: "insensitive" } }
      ],
      ...(unlocked ? {} : { AND: withoutProtected(["target", "errorMessage"]) })
    } : {})
  };
}
const maximumDuplicateGroups = 80;
const maximumDuplicateFilesPerGroup = 100;
const maximumDuplicateFilesPerResponse = 1_200;
const assistedDuplicateDecisionSchema = z.object({
  keepFileId: z.string().uuid(),
  deleteFileId: z.string().uuid(),
  groupFileIds: z.array(z.string().uuid()).min(2).max(100)
}).refine((value) => value.keepFileId !== value.deleteFileId, {
  message: "Files must be different"
}).refine((value) => value.groupFileIds.includes(value.keepFileId) && value.groupFileIds.includes(value.deleteFileId), {
  message: "Decision files must belong to the duplicate group"
});

function startOfToday(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function sevenDaysAgo(): Date {
  return new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
}

function reviewDiskFilterSql(diskIds: string[], filterRequested: boolean): Prisma.Sql {
  if (!filterRequested) return Prisma.empty;
  if (diskIds.length === 0) return Prisma.sql`AND FALSE`;
  return Prisma.sql`AND "diskId" IN (${Prisma.join(diskIds.map((id) => Prisma.sql`${id}::uuid`))})`;
}

async function countReviewedToday(protectedUnlocked: boolean, diskIds: string[] = [], filterRequested = false): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`
    SELECT COUNT(*)::bigint AS "count"
    FROM "VideoFile"
    WHERE "curationStatus" IN ('keep', 'delete')
      AND "reviewedAt" >= ${startOfToday()}
      ${visibleFilesSql(protectedUnlocked)}
      ${reviewDiskFilterSql(diskIds, filterRequested)}
  `);
  return Number(rows[0]?.count ?? 0);
}

async function countReviewedLast7Days(protectedUnlocked: boolean, diskIds: string[] = [], filterRequested = false): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`
    SELECT COUNT(*)::bigint AS "count"
    FROM "VideoFile"
    WHERE "curationStatus" IN ('keep', 'delete')
      AND "reviewedAt" >= ${sevenDaysAgo()}
      ${visibleFilesSql(protectedUnlocked)}
      ${reviewDiskFilterSql(diskIds, filterRequested)}
  `);
  return Number(rows[0]?.count ?? 0);
}

async function appMetricValue(key: string): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ valueBigInt: bigint }>>(Prisma.sql`
    SELECT "valueBigInt"
    FROM "AppMetric"
    WHERE "key" = ${key}
    LIMIT 1
  `);
  return Number(rows[0]?.valueBigInt ?? 0);
}

async function setAppMetricValue(key: string, value: bigint): Promise<void> {
  await prisma.$executeRaw(Prisma.sql`
    INSERT INTO "AppMetric" ("key", "valueBigInt", "updatedAt")
    VALUES (${key}, ${value}, CURRENT_TIMESTAMP)
    ON CONFLICT ("key") DO UPDATE
    SET "valueBigInt" = EXCLUDED."valueBigInt",
        "updatedAt" = CURRENT_TIMESTAMP
  `);
}

const companionMountedDiskIdsKey = "companion_mounted_disk_ids";
const companionStaleAfterMs = 45_000;

async function appSettingValue(key: string): Promise<string | null> {
  const rows = await prisma.$queryRaw<Array<{ value: string }>>(Prisma.sql`
    SELECT "value"
    FROM "AppSetting"
    WHERE "key" = ${key}
    LIMIT 1
  `);
  return rows[0]?.value ?? null;
}

async function companionPresence(): Promise<{
  online: boolean;
  lastSeenAt: number;
  staleAfterMs: number;
  version: number;
  mountedDiskCount: number;
  mountedDiskIds: string[];
  agents: Array<{
    installationId: string;
    name: string | null;
    version: number;
    lastSeenAt: string;
    revokedAt: string | null;
    authMode: string;
  }>;
}> {
  const [lastSeenAt, version, mountedDiskCount, mountedSetting, agents] = await Promise.all([
    appMetricValue("companion_last_seen_at"),
    appMetricValue("companion_version"),
    appMetricValue("companion_mounted_disk_count"),
    appSettingValue(companionMountedDiskIdsKey),
    prisma.companionAgent.findMany({
      where: { revokedAt: null },
      select: { installationId: true, name: true, version: true, lastSeenAt: true, revokedAt: true, authMode: true },
      orderBy: { lastSeenAt: "desc" },
      take: 20
    })
  ]);
  const online = lastSeenAt > 0 && Date.now() - lastSeenAt <= companionStaleAfterMs;
  let mountedIdentifiers: string[] = [];
  if (online && mountedSetting) {
    try {
      const parsed = JSON.parse(mountedSetting) as unknown;
      if (Array.isArray(parsed)) {
        mountedIdentifiers = [...new Set(parsed.filter((value): value is string => typeof value === "string"))].slice(0, 100);
      }
    } catch {
      mountedIdentifiers = [];
    }
  }

  const mountedDisks = mountedIdentifiers.length > 0
    ? await prisma.disk.findMany({
        where: disksByAgentIdentifiers(mountedIdentifiers),
        select: { id: true }
      })
    : [];

  return {
    online,
    lastSeenAt,
    staleAfterMs: companionStaleAfterMs,
    version,
    mountedDiskCount: online ? mountedDiskCount : 0,
    mountedDiskIds: online ? mountedDisks.map((disk) => disk.id) : [],
    agents: agents.map((agent) => ({
      installationId: agent.installationId,
      name: agent.name,
      version: agent.version,
      lastSeenAt: agent.lastSeenAt.toISOString(),
      revokedAt: agent.revokedAt?.toISOString() ?? null,
      authMode: agent.authMode
    }))
  };
}

async function recentReviewedIds(protectedUnlocked: boolean, take: number, diskIds: string[] = [], filterRequested = false): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id"::text AS "id"
    FROM "VideoFile"
    WHERE "curationStatus" IN ('keep', 'delete')
      ${visibleFilesSql(protectedUnlocked)}
      ${reviewDiskFilterSql(diskIds, filterRequested)}
    ORDER BY "reviewedAt" DESC NULLS LAST, "updatedAt" DESC
    LIMIT ${take}
  `);
  return rows.map((row) => row.id);
}

const categoryColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const categoryCreateSchema = z.object({
  label: z.string().trim().min(1).max(32),
  color: categoryColorSchema
});
const uuidParamsSchema = z.object({
  id: z.string().uuid()
});
const thumbnailParamsSchema = z.object({
  diskId: z.string().uuid(),
  videoFileId: z.string().uuid(),
  filename: z.string().regex(/^(main|frame_\d{2})\.jpg$/)
});

function categoryKeyFromLabel(label: string): string {
  const normalized = label
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return normalized || `cat-${Date.now().toString(36)}`;
}

function randomDownloadFolderSql(folders: string[]): Prisma.Sql {
  if (folders.length === 0) return Prisma.empty;
  const conditions = folders.map((folder) => {
    if (folder === ".") {
      return Prisma.sql`(
        v."relativePath" NOT LIKE ${"%/%"}
        AND v."relativePath" NOT LIKE ${"%\\\\%"} ESCAPE '\\'
      )`;
    }

    return Prisma.sql`(
      v."relativePath" LIKE ${`${escapeLikePattern(folder)}/%`} ESCAPE '\\'
      OR v."relativePath" LIKE ${`${escapeLikePattern(folder)}\\\\%`} ESCAPE '\\'
    )`;
  });
  return Prisma.sql`AND (${Prisma.join(conditions, " OR ")})`;
}

function commaList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeSearchValue(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function expandSearchVariants(value: string): string[] {
  const replacements: Record<string, string[]> = {
    a: ["a", "á"],
    e: ["e", "é"],
    i: ["i", "í"],
    n: ["n", "ñ"],
    o: ["o", "ó"],
    u: ["u", "ú", "ü"]
  };
  const normalized = normalizeSearchValue(value);
  let variants = [""];

  for (const character of normalized) {
    const options = replacements[character] ?? [character];
    variants = variants.flatMap((variant) => options.map((option) => `${variant}${option}`)).slice(0, 32);
  }

  return [...new Set([value, normalized, ...variants].filter(Boolean))].slice(0, 32);
}

function searchTokenVariants(value: string): string[][] {
  return value
    .split(/[^\p{L}\p{N}]+/u)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 8)
    .map((token) => expandSearchVariants(token));
}

// The videos whose name or path has every word, whatever its accents, through the trigram indexes.
// Null when they are too many to name one by one: the general filter does it then.
const maximumSearchedIds = 5000;

async function searchedFileIds(tokens: string[]): Promise<string[] | null> {
  const conditions = tokens.map((token) => {
    const pattern = Prisma.sql`'%' || lower(immutable_unaccent(${escapeLikePattern(token)})) || '%'`;
    return Prisma.sql`AND (lower(immutable_unaccent("filename")) LIKE ${pattern} OR lower(immutable_unaccent("relativePath")) LIKE ${pattern})`;
  });
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id"::text AS "id" FROM "VideoFile" WHERE "isPresent" ${Prisma.join(conditions, " ")} LIMIT ${maximumSearchedIds + 1}
  `);
  return rows.length > maximumSearchedIds ? null : rows.map((row) => row.id);
}

function folderLabel(path: string): string {
  if (path === ".") return "Raiz del disco";
  return path.split("/").at(-1) ?? path;
}

function folderDepth(path: string): number {
  return path === "." ? 0 : path.split("/").length;
}

function foldersFromPath(relativePath: string): string[] {
  const parts = pathSegments(relativePath);
  if (parts.length <= 1) return ["."];

  const folders: string[] = [];
  for (let index = 0; index < parts.length - 1; index += 1) {
    folders.push(parts.slice(0, index + 1).join("/"));
  }
  return folders;
}

function isHiddenSystemPath(relativePath: string): boolean {
  const root = pathSegments(relativePath)[0]?.toLowerCase();
  return root ? hiddenRootFolders.has(root) : false;
}

// An audit error inside a protected folder, seen without the PIN: what failed and where (disk,
// category, code) stays, the path and the message (which often names the file) do not.
function maskProtectedAuditError<T extends { message: string; absolutePath: string | null; relativePath: string | null }>(error: T, unlocked: boolean): T {
  if (unlocked) return error;
  const inProtected = [error.relativePath, error.absolutePath].some((value) => value != null && isProtectedPath(value));
  return inProtected ? { ...error, message: hiddenDetail, absolutePath: null, relativePath: null } : error;
}

function firstProtectedFolderPath(pathValue: string): string | null {
  const parts = pathSegments(pathValue);
  const index = parts.findIndex((segment) => {
    const normalized = segment.toLowerCase();
    return currentProtectedPatterns().some((pattern) => normalized.includes(pattern));
  });
  return index >= 0 ? parts.slice(0, index + 1).join("/") : null;
}

// The first letter is compared before the names: exact, it settles nearly every row at a tenth of
// the cost, and this filter goes in every query of the catalogue.
function inHiddenRoot(name: string, initials: string[]): Prisma.VideoFileWhereInput {
  return {
    AND: [
      { OR: initials.map((initial) => ({ relativePath: { startsWith: initial } })) },
      {
        OR: [
          { relativePath: { equals: name, mode: "insensitive" } },
          { relativePath: { startsWith: `${name}/`, mode: "insensitive" } },
          { relativePath: { startsWith: `${name}\\`, mode: "insensitive" } }
        ]
      }
    ]
  };
}

function applyHiddenPathFilter(where: Prisma.VideoFileWhereInput): void {
  where.isPresent = true;
  where.AND = [
    ...((Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []) as Prisma.VideoFileWhereInput[]),
    { NOT: [inHiddenRoot("$RECYCLE.BIN", ["$"]), inHiddenRoot("System Volume Information", ["S", "s"])] }
  ];
}

function protectedPathFilter(): Prisma.VideoFileWhereInput | null {
  if (currentProtectedPatterns().length === 0) return null;
  return {
    OR: currentProtectedPatterns().map((pattern) => ({
      relativePath: { contains: pattern, mode: "insensitive" }
    }))
  };
}

function applyProtectedPathFilter(where: Prisma.VideoFileWhereInput): void {
  const filter = protectedPathFilter();
  if (!filter) return;
  where.AND = [
    ...((Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []) as Prisma.VideoFileWhereInput[]),
    { NOT: filter }
  ];
}

// Files the web may show or act on: hidden system folders always excluded, PIN-protected
// folders excluded until the session unlocks them. Shared with the transfer routes.
export function visibleFilesWhere(protectedUnlocked: boolean, extra: Prisma.VideoFileWhereInput = {}): Prisma.VideoFileWhereInput {
  const where: Prisma.VideoFileWhereInput = { ...extra };
  applyHiddenPathFilter(where);
  if (!protectedUnlocked) applyProtectedPathFilter(where);
  return where;
}

function duplicateEligibleWhere(extra: Prisma.VideoFileWhereInput = {}): Prisma.VideoFileWhereInput {
  const where: Prisma.VideoFileWhereInput = { ...extra };
  applyHiddenPathFilter(where);
  applyProtectedPathFilter(where);
  return where;
}

const duplicateCandidateSelect = {
  id: true,
  filename: true,
  sizeBytes: true,
  durationSeconds: true,
  width: true,
  height: true,
  visualFingerprint: true
} satisfies Prisma.VideoFileSelect;

async function duplicateCandidates(where: Prisma.VideoFileWhereInput): Promise<DuplicateCandidate[]> {
  const boundedWhere: Prisma.VideoFileWhereInput = {
    ...where,
    AND: [
      ...((Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []) as Prisma.VideoFileWhereInput[]),
      { sizeBytes: { gt: 0 } }
    ]
  };
  return prisma.videoFile.findMany({ where: boundedWhere, select: duplicateCandidateSelect });
}

// The groups of the whole catalogue (or of some disks), always without the protected folders.
function eligibleDuplicateGroups(diskIds: string[] = []): Promise<DetectedDuplicateGroup[]> {
  return duplicateGroups([currentProtectedPatterns(), [...diskIds].sort()], visibleFilesSql(false, diskIds));
}

// An answer worked out from the whole catalogue, kept as text until the catalogue changes. The key
// says who asks (unlocked or not, and with which protected folders) and for what.
async function sendCatalogJson(request: FastifyRequest, reply: FastifyReply, part: "folders" | "facets", key: unknown[], compute: () => Promise<unknown>) {
  const json = await cachedJson(part, [isProtectedFolderUnlocked(request), currentProtectedPatterns(), ...key], compute);
  return reply.type("application/json; charset=utf-8").send(json);
}

// What a list leaves out: only the detail of one video (/api/files/:id) shows its technical data,
// and nobody reads the fingerprint. Together they were a quarter of every page of the catalogue.
const listOmits = { ffprobeJson: true, visualFingerprint: true } as const;

function fileIncludes() {
  return {
    disk: true,
    thumbnails: { orderBy: { kind: "asc" as const } },
    // The one unfinished transfer a file can be in, shown as "In transit".
    transferItems: {
      where: { state: { in: unfinishedStates } },
      select: { state: true, targetDiskId: true, targetFolder: true },
      take: 1
    }
  };
}

type CategoryRow = {
  videoFileId: string;
  categoryKey: string;
};

async function categoryRowsForFileIds(ids: string[]): Promise<CategoryRow[]> {
  if (ids.length === 0) return [];
  return prisma.$queryRaw<CategoryRow[]>(Prisma.sql`
    SELECT "videoFileId", "categoryKey"
    FROM "VideoFileCategory"
    WHERE "videoFileId" = ANY(${ids}::uuid[])
  `);
}

async function ensureCategory(key: string, label: string, color: string, builtIn = true): Promise<void> {
  await prisma.curationCategory.upsert({
    where: { key },
    create: { key, label, color, builtIn },
    update: { label, color, builtIn }
  });
}

async function queueDownloadsForFileIds(fileIds: string[], source = "manual"): Promise<void> {
  const uniqueIds = [...new Set(fileIds)];
  if (uniqueIds.length === 0) return;
  await ensureCategory("download", "A descargar", "#FC6121", true);
  await prisma.$transaction([
    prisma.$executeRaw(Prisma.sql`
      INSERT INTO "VideoFileCategory" ("videoFileId", "categoryKey")
      SELECT selected."id", 'download'
      FROM unnest(${uniqueIds}::uuid[]) AS selected("id")
      ON CONFLICT DO NOTHING
    `),
    prisma.$executeRaw(Prisma.sql`
      INSERT INTO "DownloadQueue" ("videoFileId", "status", "source", "requestedAt", "updatedAt")
      SELECT selected."id", 'queued', ${source}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      FROM unnest(${uniqueIds}::uuid[]) AS selected("id")
      ON CONFLICT ("videoFileId") DO UPDATE
      SET "status" = CASE
            WHEN "DownloadQueue"."status" = 'downloading' THEN "DownloadQueue"."status"
            ELSE 'queued'
          END,
          "source" = EXCLUDED."source",
          "requestedAt" = CURRENT_TIMESTAMP,
          "startedAt" = CASE WHEN "DownloadQueue"."status" = 'downloading' THEN "DownloadQueue"."startedAt" ELSE NULL END,
          "completedAt" = NULL,
          "destinationPath" = NULL,
          "errorMessage" = NULL,
          "progressBytes" = CASE WHEN "DownloadQueue"."status" = 'downloading' THEN "DownloadQueue"."progressBytes" ELSE 0 END,
          "progressUpdatedAt" = CASE WHEN "DownloadQueue"."status" = 'downloading' THEN "DownloadQueue"."progressUpdatedAt" ELSE NULL END,
          "updatedAt" = CURRENT_TIMESTAMP
    `)
  ]);
}

async function removeQueuedDownloadsForFileIds(fileIds: string[]): Promise<void> {
  const uniqueIds = [...new Set(fileIds)];
  if (uniqueIds.length === 0) return;
  await prisma.$executeRaw(Prisma.sql`
    DELETE FROM "DownloadQueue"
    WHERE "videoFileId" = ANY(${uniqueIds}::uuid[]) AND "status" IN ('queued', 'failed')
  `);
}

function monthDownloadTag(date = new Date()): { key: string; label: string } {
  const months = ["ENE", "FEB", "MAR", "ABR", "MAY", "JUN", "JUL", "AGO", "SEP", "OCT", "NOV", "DIC"];
  const year = String(date.getFullYear()).slice(-2);
  const month = months[date.getMonth()];
  return { key: `dl-${year}-${month.toLowerCase()}`, label: `${year}/${month}` };
}

async function attachCategoryKeys<T extends { id: string; curationStatus: string }>(
  files: T[]
): Promise<Array<T & { categoryKeys: string[] }>> {
  const rows = await categoryRowsForFileIds(files.map((file) => file.id));
  const byFileId = new Map<string, string[]>();
  for (const row of rows) {
    const keys = byFileId.get(row.videoFileId);
    if (keys) keys.push(row.categoryKey);
    else byFileId.set(row.videoFileId, [row.categoryKey]);
  }

  return files.map((file) => ({
    ...file,
    categoryKeys: byFileId.get(file.id) ?? (file.curationStatus !== "none" ? [file.curationStatus] : [])
  }));
}

// Folders merged by name live at different paths on different drives: match each pair exactly.
function applyLocationFilter(where: Prisma.VideoFileWhereInput, locations: Array<{ d: string; p: string }>): void {
  if (locations.length === 0) return;
  where.AND = [
    ...((Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []) as Prisma.VideoFileWhereInput[]),
    {
      OR: locations.map((location) => {
        const path = location.p.replace(/[\\/]+$/, "");
        return {
          diskId: location.d,
          OR: [
            { relativePath: { startsWith: `${path}/` } },
            { relativePath: { startsWith: `${path}\\` } }
          ]
        };
      })
    }
  ];
}

const folderFilesLimit = 400;

const folderExploreSchema = z.object({
  key: z.string().max(500).optional(),
  locations: z.array(z.object({ d: z.string().uuid(), p: z.string().trim().min(1).max(2000) })).min(1).max(100)
});

// Visible files under any of the folders, with the same visibility rules as the folder map.
async function filesUnderLocations(request: FastifyRequest, locations: Array<{ diskId: string; path: string }>) {
  const where: Prisma.VideoFileWhereInput = {
    OR: locations.map((location) => ({
      diskId: location.diskId,
      OR: [
        { relativePath: { startsWith: `${location.path}/`, mode: "insensitive" as const } },
        { relativePath: { startsWith: `${location.path}\\`, mode: "insensitive" as const } }
      ]
    }))
  };
  applyHiddenPathFilter(where);
  if (!isProtectedFolderUnlocked(request)) applyProtectedPathFilter(where);
  const files = await prisma.videoFile.findMany({
    where,
    select: { id: true, diskId: true, relativePath: true, sizeBytes: true, disk: { select: { name: true } } }
  });
  return files.map((file) => ({ id: file.id, diskId: file.diskId, diskName: file.disk.name, relativePath: file.relativePath, sizeBytes: Number(file.sizeBytes) }));
}

export async function folderGroupExclusions(): Promise<string[]> {
  const raw = await appSettingValue(folderGroupExclusionsKey);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((name): name is string => typeof name === "string") : [];
  } catch {
    return [];
  }
}

function applyFolderFilter(where: Prisma.VideoFileWhereInput, folders: string[]): void {
  if (folders.length === 0) return;

  const folderFilters: Prisma.VideoFileWhereInput[] = folders.flatMap<Prisma.VideoFileWhereInput>((folder) => {
    if (folder === ".") {
      return [
        {
          NOT: [
            { relativePath: { contains: "/" } },
            { relativePath: { contains: "\\" } }
          ]
        }
      ];
    }

    return [
      { relativePath: { startsWith: `${folder}/` } },
      { relativePath: { startsWith: `${folder}\\` } }
    ];
  });

  where.AND = [
    ...((Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []) as Prisma.VideoFileWhereInput[]),
    { OR: folderFilters }
  ];
}

// Where videos can play now: drives a Companion reports connected, and S3 buckets (they play
// through the server, with or without a Companion).
async function playableDisks(): Promise<{ diskIds: string[]; companionOnline: boolean }> {
  const presence = await companionPresence();
  const bucketDiskIds = (await prisma.disk.findMany({ where: { kind: "s3", storageBucket: { isNot: null } }, select: { id: true } })).map((disk) => disk.id);
  return { diskIds: [...(presence.online ? presence.mountedDiskIds : []), ...bucketDiskIds], companionOnline: presence.online };
}

// What the catalog shows for these filters (the grid, and the player's next and random videos
// when it was opened from the grid): the files' conditions, the tags (matched on the names
// afterwards), the order, and the duplicate groups when only duplicates are asked for.
type CatalogScope = {
  where: Prisma.VideoFileWhereInput;
  selectedTags: string[];
  orderBy: Prisma.VideoFileOrderByWithRelationInput[];
  detectedDuplicateCountById: Map<string, number> | null;
};

async function catalogFilter(
  query: Omit<z.infer<typeof filesQuerySchema>, "page" | "pageSize">,
  protectedUnlocked: boolean
): Promise<CatalogScope | { error: string }> {
  const diskIds = commaList(query.diskIds);
  const folders = commaList(query.folders);
  const selectedTags = commaList(query.tags);
  const where: Prisma.VideoFileWhereInput = {
    diskId: diskIds.length > 0 ? { in: diskIds } : query.diskId,
    extension: query.extension ? query.extension.toLowerCase() : undefined,
    sizeBytes: {
      gte: parseBigInt(query.minSize),
      lte: parseBigInt(query.maxSize)
    },
    durationSeconds: {
      gte: query.minDuration,
      lte: query.maxDuration
    },
    width: query.width,
    height: query.height,
    videoCodec: query.codec ? { contains: query.codec, mode: "insensitive" } : undefined
  };
  if (query.curationStatus) {
    where.OR = [
      { curationStatus: query.curationStatus },
      { categories: { some: { categoryKey: query.curationStatus } } }
    ];
  }

  applyHiddenPathFilter(where);
  if (!protectedUnlocked) applyProtectedPathFilter(where);

  const queryTokens = query.q ? searchTokenVariants(query.q) : [];
  const found = queryTokens.length > 0 ? await searchedFileIds(queryTokens.map(([token]) => token)) : null;
  if (found) {
    where.id = { in: found };
  } else if (queryTokens.length > 0) {
    const searchFilters: Prisma.VideoFileWhereInput[] = queryTokens.map((variants) => ({
      OR: variants.flatMap<Prisma.VideoFileWhereInput>((token) => [
        { filename: { contains: token, mode: "insensitive" } },
        { relativePath: { contains: token, mode: "insensitive" } }
      ])
    }));

    where.AND = [
      ...((Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []) as Prisma.VideoFileWhereInput[]),
      ...searchFilters
    ];
  }

  if (query.readProblemOnly) {
    where.AND = [
      ...((Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []) as Prisma.VideoFileWhereInput[]),
      readProblemWhere
    ];
  }

  applyFolderFilter(where, folders);
  if (query.locations) {
    let parsedLocations: unknown;
    try {
      parsedLocations = JSON.parse(query.locations);
    } catch {
      return { error: "Invalid locations" };
    }
    applyLocationFilter(where, folderLocationsSchema.parse(parsedLocations));
  }

  let detectedDuplicateCountById: Map<string, number> | null = null;
  if (query.duplicateOnly) {
    const detectedGroups = await eligibleDuplicateGroups();
    detectedDuplicateCountById = new Map(
      detectedGroups.flatMap((group) => group.fileIds.map((id) => [id, group.count] as const))
    );
    applyProtectedPathFilter(where);
    const duplicateIds = [...detectedDuplicateCountById.keys()];
    const searched = found && new Set(found);
    where.id = { in: searched ? duplicateIds.filter((id) => searched.has(id)) : duplicateIds };
  }

  // The id breaks ties, so the grid and «next» in the player follow exactly the same order.
  const orderBy: Prisma.VideoFileOrderByWithRelationInput[] =
    query.duplicateOnly
      ? [{ sizeBytes: "asc" }, { filename: "asc" }, { id: "asc" }]
      : [{ [query.sortBy]: query.sortDirection }, { id: "asc" }];

  return { where, selectedTags, orderBy, detectedDuplicateCountById };
}

export async function catalogRoutes(app: FastifyInstance): Promise<void> {
  app.get("/thumbnails/:diskId/:videoFileId/:filename", { preHandler: requireWebAuth }, async (request, reply) => {
    const params = thumbnailParamsSchema.parse(request.params);
    const relativePath = path.posix.join(params.diskId, params.videoFileId, params.filename);
    const thumbnail = await prisma.thumbnail.findFirst({
      where: {
        videoFileId: params.videoFileId,
        relativePath
      },
      include: {
        videoFile: true
      }
    });

    if (!thumbnail) return reply.code(404).send({ message: "Thumbnail not found" });
    if (thumbnail.videoFile.diskId !== params.diskId) return reply.code(404).send({ message: "Thumbnail not found" });
    if (isHiddenSystemPath(thumbnail.videoFile.relativePath)) return reply.code(404).send({ message: "Thumbnail not found" });
    if (isProtectedPath(thumbnail.videoFile.relativePath) && !isProtectedFolderUnlocked(request)) {
      return reply.code(403).send({ message: "PIN required" });
    }

    const baseDir = path.resolve(env.THUMBNAILS_DIR);
    const filePath = path.resolve(baseDir, ...relativePath.split("/"));
    if (!filePath.startsWith(`${baseDir}${path.sep}`)) {
      return reply.code(404).send({ message: "Thumbnail not found" });
    }

    try {
      const image = await fs.readFile(filePath);
      return reply
        .type("image/jpeg")
        .header("Cache-Control", "private, max-age=86400")
        .send(image);
    } catch {
      return reply.code(404).send({ message: "Thumbnail not found" });
    }
  });

  app.get("/api/disks", { preHandler: requireWebAuth }, async () => {
    const disks = await prisma.disk.findMany({ orderBy: { name: "asc" } });
    return { disks: disks.map(serializeDisk) };
  });

  app.delete("/api/admin/disks/:id/catalog", { preHandler: requireWebAuth }, async (request, reply) => {
    const { id } = uuidParamsSchema.parse(request.params);
    const disk = await prisma.disk.findUnique({ where: { id } });
    if (!disk) return reply.code(404).send({ message: "Disk not found" });

    const [thumbnails, files, errors, scans, updatedDisk] = await prisma.$transaction([
      prisma.thumbnail.deleteMany({ where: { videoFile: { is: { diskId: id } } } }),
      prisma.videoFile.deleteMany({ where: { diskId: id } }),
      prisma.agentError.deleteMany({ where: { diskId: id } }),
      prisma.scan.deleteMany({ where: { diskId: id } }),
      prisma.disk.update({
        where: { id },
        data: { lastScannedAt: new Date() }
      })
    ]);

    let thumbnailFilesRemoved = true;
    let thumbnailFileWarning: string | null = null;
    try {
      await fs.rm(path.join(env.THUMBNAILS_DIR, id), { recursive: true, force: true });
    } catch (error) {
      thumbnailFilesRemoved = false;
      thumbnailFileWarning = error instanceof Error ? error.message : "Could not remove thumbnail files";
    }

    return {
      ok: true,
      disk: serializeDisk(updatedDisk),
      deleted: {
        files: files.count,
        thumbnails: thumbnails.count,
        errors: errors.count,
        scans: scans.count
      },
      thumbnailFilesRemoved,
      thumbnailFileWarning
    };
  });

  // Forgets a drive that no longer exists: its catalog, scans, errors, starred and favorite folders.
  // Deletion history keeps the drive name. Refused while the drive is connected (the next scan
  // would add it back) or while files from or to it wait in the Companion staging folder.
  app.delete("/api/admin/disks/:id", { preHandler: requireWebAuth }, async (request, reply) => {
    const { id } = uuidParamsSchema.parse(request.params);
    const disk = await prisma.disk.findUnique({ where: { id } });
    if (!disk) return reply.code(404).send({ message: "Disk not found" });
    const presence = await companionPresence();
    if (presence.mountedDiskIds.includes(id)) {
      return reply.code(409).send({ message: "This drive is connected to the Companion; disconnect it before removing it" });
    }
    const driveItems = { OR: [{ sourceDiskId: id }, { targetDiskId: id }] };
    const inStaging = await prisma.transferItem.count({
      where: { ...driveItems, state: { in: unfinishedStates.filter((state) => state !== "pending") } }
    });
    if (inStaging > 0) {
      return reply.code(409).send({ message: "Files from or to this drive are in the Companion staging folder", inStaging });
    }

    const touchedJobs = await prisma.transferItem.findMany({ where: { ...driveItems, state: "pending" }, select: { jobId: true }, distinct: ["jobId"] });
    const [cancelled, jobs, thumbnails, files] = await prisma.$transaction([
      prisma.transferItem.updateMany({
        where: { ...driveItems, state: "pending" },
        data: { state: "cancelled", claimedBy: null, error: "La unidad se eliminó de VideoCAT" }
      }),
      // Every item of these jobs is finished now; the starred folders go with the drive.
      prisma.transferJob.deleteMany({ where: { destination: { diskId: id } } }),
      prisma.thumbnail.deleteMany({ where: { videoFile: { is: { diskId: id } } } }),
      prisma.videoFile.deleteMany({ where: { diskId: id } }),
      prisma.disk.delete({ where: { id } })
    ]);
    for (const { jobId } of touchedJobs) await closeFinishedJob(jobId);

    let thumbnailFilesRemoved = true;
    try {
      await fs.rm(path.join(env.THUMBNAILS_DIR, id), { recursive: true, force: true });
    } catch {
      thumbnailFilesRemoved = false;
    }
    const deleted = { files: files.count, thumbnails: thumbnails.count, transfersCancelled: cancelled.count, transferJobs: jobs.count };
    await recordAction({
      action: "disk.remove",
      actorType: "web",
      actorId: "admin",
      requestId: request.id,
      target: disk.name,
      metadata: { diskName: disk.name, volumeId: disk.volumeId, driveLetter: disk.driveLetter },
      result: deleted
    });
    return { ok: true, deleted, thumbnailFilesRemoved };
  });

  app.get("/api/admin/disks/overview", { preHandler: requireWebAuth }, async (request) => {
    const unlocked = isProtectedFolderUnlocked(request);
    const disks = await prisma.disk.findMany({
      include: {
        _count: { select: { scans: true, agentErrors: true, deletionRecords: true } },
        health: { select: { status: true, checkedAt: true, evaluation: true } }
      },
      orderBy: { name: "asc" }
    });
    const activityLimit = Math.max(40, Math.min(400, disks.length * 8));
    const [fileStats, readProblems, readRetries, recentScans, recentDeletions, freshness] = await Promise.all([
      prisma.videoFile.groupBy({
        by: ["diskId", "isPresent"],
        _count: { _all: true },
        _sum: { sizeBytes: true }
      }),
      prisma.videoFile.groupBy({ by: ["diskId"], where: readProblemWhere, _count: { _all: true } }),
      prisma.videoFile.groupBy({ by: ["diskId"], where: { ...readProblemWhere, readRetryAt: { not: null } }, _count: { _all: true } }),
      prisma.scan.findMany({
        orderBy: { startedAt: "desc" },
        take: activityLimit,
        select: {
          id: true,
          diskId: true,
          status: true,
          startedAt: true,
          finishedAt: true,
          fileCount: true,
          errorCount: true
        }
      }),
      prisma.deletionRecord.findMany({
        where: { diskId: { not: null } },
        orderBy: { attemptedAt: "desc" },
        take: activityLimit,
        select: {
          id: true,
          diskId: true,
          status: true,
          attemptedAt: true,
          completedAt: true,
          filename: true,
          relativePath: true,
          sizeBytes: true
        }
      }),
      diskFreshnessLimits()
    ]);

    return {
      freshness,
      disks: disks.map((disk) => {
        const present = fileStats.find((item) => item.diskId === disk.id && item.isPresent);
        const missing = fileStats.find((item) => item.diskId === disk.id && !item.isPresent);
        const latestScan = recentScans.find((scan) => scan.diskId === disk.id) ?? null;
        const actions = [
          ...recentScans.filter((scan) => scan.diskId === disk.id).slice(0, 4).map((scan) => ({
            id: scan.id,
            type: "scan" as const,
            status: scan.status,
            occurredAt: scan.finishedAt ?? scan.startedAt,
            fileCount: scan.fileCount,
            errorCount: scan.errorCount,
            filename: null,
            sizeBytes: null
          })),
          ...recentDeletions.filter((record) => record.diskId === disk.id).slice(0, 4).map((record) => ({
            id: record.id,
            type: "deletion" as const,
            status: record.status,
            occurredAt: record.completedAt ?? record.attemptedAt,
            fileCount: null,
            errorCount: null,
            filename: unlocked || !isProtectedPath(record.relativePath) ? record.filename : hiddenFolderLabel,
            sizeBytes: Number(record.sizeBytes)
          }))
        ]
          .sort((left, right) => right.occurredAt.getTime() - left.occurredAt.getTime())
          .slice(0, 5);
        const { _count, health, ...diskRecord } = disk;
        const totalBytes = disk.totalBytes == null ? null : Number(disk.totalBytes);
        const freeBytes = disk.freeBytes == null ? null : Number(disk.freeBytes);

        return {
          disk: serializeDisk(diskRecord),
          storage: {
            totalBytes,
            freeBytes,
            usedBytes: totalBytes == null || freeBytes == null ? null : Math.max(0, totalBytes - freeBytes),
            catalogedBytes: Number(present?._sum.sizeBytes ?? 0n)
          },
          catalog: {
            presentFiles: present?._count._all ?? 0,
            missingFiles: missing?._count._all ?? 0,
            scanCount: _count.scans,
            errorCount: _count.agentErrors,
            deletionCount: _count.deletionRecords,
            readProblemFiles: readProblems.find((item) => item.diskId === disk.id)?._count._all ?? 0,
            readRetryFiles: readRetries.find((item) => item.diskId === disk.id)?._count._all ?? 0
          },
          latestScan,
          health: health ? healthSummary(health) : null,
          recentActions: actions
        };
      })
    };
  });

  // The name people see for a drive. Without a name, it goes back to the detected one on the next scan.
  app.patch("/api/disks/:id", { preHandler: requireWebAuth }, async (request, reply) => {
    const { id } = uuidParamsSchema.parse(request.params);
    const body = z.object({ name: z.string().trim().min(1).max(80).nullable() }).parse(request.body);
    const disk = await prisma.disk.findUnique({ where: { id } });
    if (!disk) return reply.code(404).send({ message: "Disk not found" });
    const updated = await prisma.disk.update({
      where: { id },
      data: body.name ? { name: body.name, nameLocked: true } : { nameLocked: false }
    });
    await recordAction({ action: "disk.rename", actorType: "web", actorId: "admin", diskId: id, target: body.name ?? "(detected name)", result: { previous: disk.name } });
    return { disk: serializeDisk(updated) };
  });

  // A drive at risk: Duplicados proposes deleting its copies and keeps the ones on other drives.
  app.put("/api/disks/:id/at-risk", { preHandler: requireWebAuth }, async (request, reply) => {
    const { id } = uuidParamsSchema.parse(request.params);
    const body = z.object({ atRisk: z.boolean() }).parse(request.body);
    const disk = await prisma.disk.findUnique({ where: { id } });
    if (!disk) return reply.code(404).send({ message: "Disk not found" });
    const updated = await prisma.disk.update({ where: { id }, data: { atRisk: body.atRisk } });
    await recordAction({ action: "disk.at-risk", actorType: "web", actorId: "admin", diskId: id, target: body.atRisk ? "at risk" : "not at risk", result: { previous: disk.atRisk } });
    return { disk: serializeDisk(updated) };
  });

  app.get("/api/categories", { preHandler: requireWebAuth }, async () => {
    const categories = await prisma.curationCategory.findMany({
      orderBy: [{ builtIn: "desc" }, { label: "asc" }]
    });
    return { categories };
  });

  app.post("/api/categories", { preHandler: requireWebAuth }, async (request, reply) => {
    const body = categoryCreateSchema.parse(request.body);
    const key = categoryKeyFromLabel(body.label);
    const existing = await prisma.curationCategory.findUnique({ where: { key } });
    if (existing) return reply.code(409).send({ message: "Category already exists" });

    const category = await prisma.curationCategory.create({
      data: {
        key,
        label: body.label,
        color: body.color.toUpperCase()
      }
    });

    return { category };
  });

  app.delete("/api/categories/:key", { preHandler: requireWebAuth }, async (request, reply) => {
    const { key } = z.object({ key: categoryKeySchema }).parse(request.params);
    const category = await prisma.curationCategory.findUnique({ where: { key } });
    if (!category) return reply.code(404).send({ message: "Category not found" });
    if (category.builtIn) {
      return reply.code(400).send({ message: "This category cannot be deleted" });
    }

    await prisma.$transaction([
      prisma.videoFile.updateMany({
        where: { curationStatus: key },
        data: { curationStatus: "none" }
      }),
      prisma.curationCategory.delete({ where: { key } })
    ]);

    return { ok: true };
  });

  // Every folder on the chosen disks, by name, for the catalog's «Carpetas» view: the same files
  // the catalog shows (no system folders; protected ones only once the PIN unlocked them).
  app.get("/api/folders", { preHandler: requireWebAuth }, async (request, reply) => {
    const query = foldersQuerySchema.parse(request.query);
    const protectedUnlocked = isProtectedFolderUnlocked(request);
    const onlyProtected = query.protected === "1";
    if (onlyProtected && !protectedUnlocked) return { folders: [], disks: [], protectedUnlocked };
    const diskIds = commaList(query.diskIds);
    return sendCatalogJson(request, reply, "folders", ["folders", onlyProtected, diskIds], async () => {
      const files = await placedFiles(protectedUnlocked, diskIds);
      const visible = files.filter((file) => {
        const protectedFolder = firstProtectedFolderPath(file.relativePath);
        return onlyProtected ? protectedFolder !== null : protectedUnlocked || !protectedFolder;
      });
      const folders = buildFolderIndex(visible);
      const usedDiskIds = [...new Set(folders.flatMap((folder) => folder.diskIds))];
      const disks = await prisma.disk.findMany({ where: { id: { in: usedDiskIds } }, select: { id: true, name: true } });
      return { folders, disks, protectedUnlocked };
    });
  });

  app.get("/api/facets", { preHandler: requireWebAuth }, async (request, reply) => {
    const query = facetsQuerySchema.parse(request.query);
    const protectedUnlocked = isProtectedFolderUnlocked(request);
    const diskIds = commaList(query.diskIds);
    return sendCatalogJson(request, reply, "facets", ["facets", diskIds], async () => {
      // The protected ones too: a locked folder is listed, closed and with its count.
      const [files, categoryRows] = await Promise.all([
        facetFiles(true, diskIds),
        prisma.videoFileCategory.findMany({ select: { videoFileId: true, categoryKey: true } })
      ]);
      const categoryRowsByFileId = new Map<string, string[]>();
      for (const row of categoryRows) {
        const keys = categoryRowsByFileId.get(row.videoFileId);
        if (keys) keys.push(row.categoryKey);
        else categoryRowsByFileId.set(row.videoFileId, [row.categoryKey]);
      }

      const folderCounts = new Map<string, number>();
      const tagCounts = new Map<string, number>();
      const extensionCounts = new Map<string, number>();
      const curationCounts = new Map<string, number>();

      for (const file of files) {
        const protectedFolder = firstProtectedFolderPath(file.relativePath);
        const visibleFolderSource = protectedFolder && !protectedUnlocked ? `${protectedFolder}/__locked__` : file.relativePath;

        for (const folder of foldersFromPath(visibleFolderSource)) {
          folderCounts.set(folder, (folderCounts.get(folder) ?? 0) + 1);
        }

        if (protectedFolder && !protectedUnlocked) continue;

        const categoryKeys = (categoryRowsByFileId.get(file.id) ?? []).length > 0
          ? categoryRowsByFileId.get(file.id)!
          : file.curationStatus !== "none"
            ? [file.curationStatus]
            : [];
        for (const categoryKey of categoryKeys) {
          curationCounts.set(categoryKey, (curationCounts.get(categoryKey) ?? 0) + 1);
        }

        if (file.extension) {
          extensionCounts.set(file.extension, (extensionCounts.get(file.extension) ?? 0) + 1);
        }

        for (const tag of tagsFromFilename(file.filename)) {
          tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
        }
      }

      const folders = [...folderCounts.entries()]
        .map(([path, count]) => ({
          path,
          label: folderLabel(path),
          depth: folderDepth(path),
          count,
          locked: !protectedUnlocked && isProtectedPath(path)
        }))
        .sort((a, b) => a.path.localeCompare(b.path))
        .slice(0, 300);

      const tags = [...tagCounts.entries()]
        .map(([tag, count]) => ({ tag, count }))
        .filter((item) => item.count > 1)
        .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
        .slice(0, 100);

      const extensions = [...extensionCounts.entries()]
        .map(([extension, count]) => ({ extension, count }))
        .sort((a, b) => a.extension.localeCompare(b.extension));

      const categories = await prisma.curationCategory.findMany({
        orderBy: [{ builtIn: "desc" }, { label: "asc" }]
      });
      const curationStatuses = categories.map((category) => ({
        key: category.key,
        label: category.label,
        color: category.color,
        builtIn: category.builtIn,
        count: curationCounts.get(category.key) ?? 0
      }));

      return { folders, tags, extensions, curationStatuses, protectedUnlocked };
    });
  });

  app.get("/api/files", { preHandler: requireWebAuth }, async (request, reply) => {
    const query = filesQuerySchema.parse(request.query);
    const scope = await catalogFilter(query, isProtectedFolderUnlocked(request));
    if ("error" in scope) return reply.code(400).send({ message: scope.error });
    const { where, selectedTags, orderBy, detectedDuplicateCountById } = scope;
    const skip = (query.page - 1) * query.pageSize;

    let total: number;
    // Size of every match, not just this page: what a search or filter adds up to.
    let totalBytes: number;
    let files;

    if (selectedTags.length > 0) {
      const candidates = await prisma.videoFile.findMany({
        where,
        select: {
          id: true,
          filename: true,
          sizeBytes: true
        },
        orderBy
      });
      const matching = candidates.filter((file) => {
        const fileTags = tagsFromFilename(file.filename);
        return selectedTags.every((tag) => fileTags.includes(tag));
      });
      const matchingIds = matching.map((file) => file.id);
      totalBytes = matching.reduce((sum, file) => sum + Number(file.sizeBytes), 0);
      const pageIds = matchingIds.slice(skip, skip + query.pageSize);
      const filesById = await prisma.videoFile.findMany({
        where: { id: { in: pageIds } },
        omit: listOmits,
        include: fileIncludes()
      });

      const sortIndex = new Map(pageIds.map((id, index) => [id, index]));
      files = filesById.sort((a, b) => (sortIndex.get(a.id) ?? 0) - (sortIndex.get(b.id) ?? 0));
      total = matchingIds.length;
    } else {
      let sum;
      [sum, files] = await Promise.all([
        prisma.videoFile.aggregate({ where, _count: { _all: true }, _sum: { sizeBytes: true } }),
        prisma.videoFile.findMany({
          where,
          omit: listOmits,
          include: fileIncludes(),
          orderBy,
          skip,
          take: query.pageSize
        })
      ]);
      total = sum._count._all;
      totalBytes = Number(sum._sum.sizeBytes ?? 0n);
    }

    const sizes = [...new Set(files.map((file) => file.sizeBytes.toString()))].map((value) => BigInt(value));
    const duplicateGroups =
      sizes.length > 0
        ? await prisma.videoFile.groupBy({
            by: ["sizeBytes"],
            where: duplicateEligibleWhere({ sizeBytes: { in: sizes } }),
            _count: { _all: true }
          })
        : [];
    const duplicateCountBySize = new Map(duplicateGroups.map((group) => [group.sizeBytes.toString(), group._count._all]));
    const filesWithCategories = await attachCategoryKeys(files);

    return {
      files: filesWithCategories.map((file) =>
        serializeFile(
          file,
          isProtectedPath(file.relativePath)
            ? 0
            : (detectedDuplicateCountById?.get(file.id) ?? duplicateCountBySize.get(file.sizeBytes.toString()) ?? 0)
        )
      ),
      page: query.page,
      pageSize: query.pageSize,
      totalBytes,
      total
    };
  });

  // «Reproducción aleatoria»: a batch of videos at random from what can play now (connected
  // drives and S3 buckets), none of those the queue already holds. The page asks for 10 to
  // start and grows the queue in the background while the first one plays.
  app.post("/api/playback/shuffle", { preHandler: requireWebAuth }, async (request, reply) => {
    const body = shufflePlaybackSchema.parse(request.body ?? {});
    const presence = await companionPresence();
    const bucketDiskIds = (await prisma.disk.findMany({ where: { kind: "s3", storageBucket: { isNot: null } }, select: { id: true } })).map((disk) => disk.id);
    const playableDiskIds = [...(presence.online ? presence.mountedDiskIds : []), ...bucketDiskIds];
    if (playableDiskIds.length === 0) {
      return reply.code(409).send({ message: presence.online ? "No connected disks are available" : "Companion is offline" });
    }
    const where: Prisma.VideoFileWhereInput = { diskId: { in: playableDiskIds } };
    applyHiddenPathFilter(where);
    if (!isProtectedFolderUnlocked(request)) applyProtectedPathFilter(where);
    const rows = await prisma.videoFile.findMany({ where, select: { id: true, relativePath: true } });
    const excluded = new Set(body.excludeIds);
    const candidates = rows.filter((row) => !excluded.has(row.id) && !isHiddenSystemPath(row.relativePath)).map((row) => row.id);
    return { ids: sampleIds(candidates, body.count), available: candidates.length };
  });

  // Another video at random from what the grid shows (its filters: a folder, a search, a disk…)
  // that can play now: connected drives and S3 buckets. With no filters, anything that can play.
  app.get("/api/playback/random", { preHandler: requireWebAuth }, async (request, reply) => {
    const query = randomPlaybackQuerySchema.parse(request.query);
    const scope = await catalogFilter(query, isProtectedFolderUnlocked(request));
    if ("error" in scope) return reply.code(400).send({ message: scope.error });
    const playable = await playableDisks();
    if (playable.diskIds.length === 0) {
      return reply.code(409).send({ message: playable.companionOnline ? "No connected disks are available" : "Companion is offline" });
    }

    const where: Prisma.VideoFileWhereInput = {
      AND: [scope.where, { diskId: { in: playable.diskIds } }, ...(query.excludeId ? [{ id: { not: query.excludeId } }] : [])]
    };
    let pickedId: string | null = null;
    let available: number;
    if (scope.selectedTags.length > 0) {
      // Tags are read from the names: pick among the matching ones.
      const rows = await prisma.videoFile.findMany({ where, select: { id: true, filename: true } });
      const matching = rows.filter((row) => scope.selectedTags.every((tag) => tagsFromFilename(row.filename).includes(tag)));
      available = matching.length;
      if (available > 0) pickedId = matching[randomInt(available)].id;
    } else {
      available = await prisma.videoFile.count({ where });
      if (available > 0) {
        const row = await prisma.videoFile.findFirst({ where, select: { id: true }, orderBy: { id: "asc" }, skip: randomInt(available) });
        pickedId = row?.id ?? null;
      }
    }
    if (!pickedId) {
      return reply.code(404).send({ message: "No other playable video is available here" });
    }
    const file = await prisma.videoFile.findUnique({ where: { id: pickedId }, include: fileIncludes() });
    if (!file) return reply.code(404).send({ message: "No other playable video is available here" });

    const [fileWithCategories] = await attachCategoryKeys([file]);
    return { file: serializeFile(fileWithCategories, 0), available };
  });

  // The next (or previous) video of the grid, in its order and across its pages, that can play
  // now: the player keeps going through a folder, a search or a filter, and skips what is on a
  // drive that is not connected.
  app.get("/api/playback/next", { preHandler: requireWebAuth }, async (request, reply) => {
    const query = nextPlaybackQuerySchema.parse(request.query);
    const scope = await catalogFilter(query, isProtectedFolderUnlocked(request));
    if ("error" in scope) return reply.code(400).send({ message: scope.error });
    const playable = await playableDisks();
    const playableIds = new Set(playable.diskIds);

    const rows = await prisma.videoFile.findMany({ where: scope.where, select: { id: true, filename: true, diskId: true }, orderBy: scope.orderBy });
    const list = scope.selectedTags.length > 0
      ? rows.filter((row) => scope.selectedTags.every((tag) => tagsFromFilename(row.filename).includes(tag)))
      : rows;
    const index = list.findIndex((row) => row.id === query.currentId);
    // Nothing more to play here: not an error, the player just stops.
    if (index < 0) return { file: null, reason: "outside" };

    const step = query.direction === "-1" ? -1 : 1;
    for (let at = index + step; at >= 0 && at < list.length; at += step) {
      if (!playableIds.has(list[at].diskId)) continue;
      const file = await prisma.videoFile.findUnique({ where: { id: list[at].id }, include: fileIncludes() });
      if (!file) continue;
      const [fileWithCategories] = await attachCategoryKeys([file]);
      return { file: serializeFile(fileWithCategories, 0), position: at + 1, total: list.length };
    }
    return { file: null, reason: "end" };
  });

  // Full cards for a known list of files (for example the queue of a grouping session), in that order.
  app.post("/api/files/by-ids", { preHandler: requireWebAuth }, async (request) => {
    const body = z.object({ ids: z.array(z.string().uuid()).max(50) }).parse(request.body);
    const files = await prisma.videoFile.findMany({
      where: visibleFilesWhere(isProtectedFolderUnlocked(request), { id: { in: body.ids }, isPresent: true }),
      include: fileIncludes()
    });
    const byId = new Map((await attachCategoryKeys(files)).map((file) => [file.id, file]));
    return { files: body.ids.flatMap((id) => (byId.has(id) ? [serializeFile(byId.get(id)!, 0)] : [])) };
  });

  app.get("/api/files/:id", { preHandler: requireWebAuth }, async (request, reply) => {
    const { id } = fileParamsSchema.parse(request.params);
    const protectedUnlocked = isProtectedFolderUnlocked(request);
    const file = await prisma.videoFile.findUnique({
      where: { id },
      include: fileIncludes()
    });
    if (!file || !file.isPresent) return reply.code(404).send({ message: "File not found" });
    if (isHiddenSystemPath(file.relativePath)) return reply.code(404).send({ message: "File not found" });
    if (isProtectedPath(file.relativePath) && !protectedUnlocked) {
      return reply.code(403).send({ message: "PIN required" });
    }

    if (isProtectedPath(file.relativePath)) {
      const [fileWithCategories] = await attachCategoryKeys([file]);
      return {
        file: serializeFile(fileWithCategories, 0),
        duplicates: []
      };
    }

    const durationWindow = file.durationSeconds
      ? Math.max(2.5, file.durationSeconds * 0.016)
      : null;
    const candidates = await duplicateCandidates(duplicateEligibleWhere({
      OR: [
        { sizeBytes: file.sizeBytes },
        ...(durationWindow != null
          ? [{
              visualFingerprint: { not: null },
              durationSeconds: { gte: file.durationSeconds! - durationWindow, lte: file.durationSeconds! + durationWindow }
            }]
          : [])
      ]
    }));
    const duplicateGroup = findDuplicateGroups(candidates).find((group) => group.fileIds.includes(file.id));
    const duplicateIds = duplicateGroup?.fileIds.filter((candidateId) => candidateId !== file.id).slice(0, 20) ?? [];
    const duplicates = await prisma.videoFile.findMany({
      where: duplicateEligibleWhere({ id: { in: duplicateIds } }),
      include: fileIncludes(),
      orderBy: { filename: "asc" }
    });
    const duplicateCount = duplicateGroup?.count ?? 1;
    const [fileWithCategories] = await attachCategoryKeys([file]);
    const duplicatesWithCategories = await attachCategoryKeys(duplicates);

    return {
      file: serializeFile(fileWithCategories, duplicateCount),
      duplicates: duplicatesWithCategories.map((duplicate) => ({
        ...serializeFile(duplicate, duplicateCount),
        duplicateConfidence: duplicateGroup?.confidence,
        duplicateMatchType: duplicateGroup?.matchType,
        duplicateReasons: duplicateGroup?.reasons ?? []
      }))
    };
  });

  app.delete("/api/files/:id/catalog", { preHandler: requireWebAuth }, async (request, reply) => {
    const { id } = uuidParamsSchema.parse(request.params);
    const protectedUnlocked = isProtectedFolderUnlocked(request);
    const file = await prisma.videoFile.findUnique({ where: { id } });
    if (!file || !file.isPresent) return reply.code(404).send({ message: "File not found" });
    if (isHiddenSystemPath(file.relativePath)) return reply.code(404).send({ message: "File not found" });
    if (isProtectedPath(file.relativePath) && !protectedUnlocked) {
      return reply.code(403).send({ message: "PIN required" });
    }

    const result = await finalizeDeletion(id, "deleted", { source: "manual" });
    if (!result) return reply.code(404).send({ message: "File not found" });

    return {
      ok: true,
      ...result
    };
  });

  app.get("/api/folder-usage", { preHandler: requireWebAuth }, async (request, reply) => {
    const diskIds = commaList(diskIdsQuerySchema.parse(request.query).diskIds);
    return sendCatalogJson(request, reply, "folders", ["usage", diskIds], async () => {
      const files = await placedFiles(isProtectedFolderUnlocked(request), diskIds);
      const folders = new Map<string, { diskId: string; diskName: string; folder: string; sizeBytes: number; fileCount: number; estimated: boolean }>();
      for (const file of files) {
        const parts = pathSegments(file.relativePath);
        const folder = parts.length > 1 ? parts.slice(0, -1).join("/") : ".";
        const key = `${file.diskId}:${folder}`;
        const existing = folders.get(key) ?? {
          diskId: file.diskId,
          diskName: file.diskName,
          folder,
          sizeBytes: 0,
          fileCount: 0,
          estimated: true
        };
        existing.fileCount += 1;
        if (file.folderSizeBytes != null) {
          existing.sizeBytes = Math.max(existing.sizeBytes, file.folderSizeBytes);
          existing.estimated = false;
        } else if (existing.estimated) {
          existing.sizeBytes += file.sizeBytes;
        }
        folders.set(key, existing);
      }

      return {
        folders: [...folders.values()].sort((a, b) => b.sizeBytes - a.sizeBytes).slice(0, 120)
      };
    });
  });

  app.get("/api/audit/errors", { preHandler: requireWebAuth }, async (request) => {
    const query = auditErrorsQuerySchema.parse(request.query);
    const unlocked = isProtectedFolderUnlocked(request);
    const where = auditErrorWhere(query, unlocked);
    const grouped = query.grouped === "true";
    const [summary, total, errors] = await Promise.all([
      prisma.agentError.groupBy({
        by: ["category", "phase"],
        where,
        _count: { _all: true },
        orderBy: { _count: { category: "desc" } },
        take: 50
      }),
      prisma.agentError.count({ where }),
      prisma.agentError.findMany({
        where,
        include: {
          disk: { select: { name: true } },
          scan: { select: { startedAt: true } }
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        ...(grouped ? { take: maximumAuditGroupingRows } : {
          take: query.limit + 1,
          ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {})
        })
      })
    ]);
    const page = (grouped ? errors : errors.slice(0, query.limit)).map((error) => maskProtectedAuditError(error, unlocked));
    const rows = page.map((error) => ({
      id: error.id,
      diskName: error.disk.name,
      category: error.category,
      phase: error.phase,
      code: error.code,
      message: error.message,
      absolutePath: error.absolutePath,
      relativePath: error.relativePath,
      createdAt: error.createdAt,
      scanStartedAt: error.scan?.startedAt ?? null
    }));

    return {
      total,
      summary: summary.map((item) => ({
        category: item.category,
        phase: item.phase,
        count: item._count._all
      })),
      errors: grouped ? [] : rows,
      groups: grouped ? groupAuditErrors(rows).slice(0, query.limit) : undefined,
      nextCursor: !grouped && errors.length > query.limit ? page.at(-1)?.id ?? null : null
    };
  });

  app.get("/api/audit/actions", { preHandler: requireWebAuth }, async (request) => {
    const query = actionAuditQuerySchema.parse(request.query);
    const unlocked = isProtectedFolderUnlocked(request);
    const actions = await prisma.actionAudit.findMany({
      where: actionAuditWhere(query, unlocked),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {})
    });
    const page = await maskProtectedActions(actions.slice(0, query.limit), unlocked);
    return {
      actions: page.map((item) => ({
        id: item.id,
        action: item.action,
        status: item.status,
        actorType: item.actorType,
        actorId: item.actorId,
        requestId: item.requestId,
        diskId: item.diskId,
        videoFileId: item.videoFileId,
        target: item.target,
        metadata: item.metadata,
        result: item.result,
        errorCode: item.errorCode,
        errorMessage: item.errorMessage,
        startedAt: item.startedAt,
        completedAt: item.completedAt,
        createdAt: item.createdAt
      })),
      nextCursor: actions.length > query.limit ? page.at(-1)?.id ?? null : null
    };
  });

  app.get("/api/audit/export", { preHandler: requireWebAuth }, async (request, reply) => {
    const query = auditExportQuerySchema.parse(request.query);
    const unlocked = isProtectedFolderUnlocked(request);
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    let csv: string;
    if (query.type === "errors") {
      const errors = await prisma.agentError.findMany({
        where: auditErrorWhere(query, unlocked),
        include: { disk: { select: { name: true } } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: maximumAuditExportRows
      });
      csv = toCsv(
        ["createdAt", "disk", "category", "phase", "code", "message", "relativePath"],
        errors.map((error) => maskProtectedAuditError(error, unlocked)).map((error) => [error.createdAt, error.disk.name, error.category, error.phase, error.code, error.message, error.relativePath])
      );
    } else {
      const actions = await prisma.actionAudit.findMany({
        where: actionAuditWhere(query, unlocked),
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: maximumAuditExportRows
      });
      csv = toCsv(
        ["createdAt", "action", "status", "actorType", "actorId", "target", "errorCode", "errorMessage", "completedAt"],
        (await maskProtectedActions(actions, unlocked)).map((item) => [item.createdAt, item.action, item.status, item.actorType, item.actorId, item.target, item.errorCode, item.errorMessage, item.completedAt])
      );
    }
    return reply
      .type("text/csv; charset=utf-8")
      .header("Content-Disposition", `attachment; filename="videocat-audit-${query.type}-${stamp}.csv"`)
      .send(csv);
  });

  app.get("/api/folder-usage/tree", { preHandler: requireWebAuth }, async (request, reply) => {
    const query = folderTreeQuerySchema.parse(request.query);
    const diskIds = commaList(query.diskIds);
    const prefix = query.prefix ?? "";
    return sendCatalogJson(request, reply, "folders", ["tree", diskIds, prefix], async () =>
      folderTreeLevel(await placedFiles(isProtectedFolderUnlocked(request), diskIds), prefix));
  });

  app.get("/api/folder-groups", { preHandler: requireWebAuth }, async (request, reply) => {
    const diskIds = commaList(diskIdsQuerySchema.parse(request.query).diskIds);
    const [excludedNames, disks] = await Promise.all([
      folderGroupExclusions(),
      prisma.disk.findMany({
        where: { ...(diskIds.length > 0 ? { id: { in: diskIds } } : {}), freeBytes: { not: null } },
        select: { id: true, name: true, driveLetter: true, freeBytes: true },
        orderBy: { name: "asc" }
      })
    ]);
    // Free space of the selected drives (last scan or live report), drawn on the map in one color.
    const free = disks.filter((disk) => Number(disk.freeBytes) > 0).map((disk) => ({ diskId: disk.id, diskName: disk.name, driveLetter: disk.driveLetter, freeBytes: Number(disk.freeBytes) }));
    return sendCatalogJson(request, reply, "folders", ["groups", diskIds, excludedNames, free], async () => ({
      excludedNames,
      free,
      ...buildFolderGroups(await placedFiles(isProtectedFolderUnlocked(request), diskIds), { excludedNames })
    }));
  });

  // Exploring Uso por carpeta: the tree of one folder (or of same-named folders), any depth.
  app.post("/api/folder-groups/subtree", { preHandler: requireWebAuth }, async (request, reply) => {
    const body = folderExploreSchema.parse(request.body);
    const locations = body.locations.map((location) => ({ diskId: location.d, path: location.p.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "") }));
    const files = await filesUnderLocations(request, locations);
    const node = buildFolderSubtree(files, locations, { key: body.key ?? "s:root" });
    if (!node) return reply.code(404).send({ message: "Folder not found" });
    return { node };
  });

  // The videos of a folder, largest first, for the last level of the exploration.
  app.post("/api/folder-groups/files", { preHandler: requireWebAuth }, async (request) => {
    const body = folderExploreSchema.extend({ direct: z.boolean().default(true) }).parse(request.body);
    const locations = body.locations.map((location) => ({ diskId: location.d, path: location.p.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "") }));
    // "direct": only the files sitting in the folder itself, not in its subfolders.
    const directlyIn = (file: { diskId: string; relativePath: string }) => locations.some((location) => {
      const prefix = `${location.path.toLowerCase()}/`;
      const path = file.relativePath.replace(/\\/g, "/").toLowerCase();
      return location.diskId === file.diskId && path.startsWith(prefix) && !path.slice(prefix.length).includes("/");
    });
    const inside = (await filesUnderLocations(request, locations)).filter((file) => !body.direct || directlyIn(file));
    const largest = [...inside].sort((left, right) => right.sizeBytes - left.sizeBytes).slice(0, folderFilesLimit);
    const records = await prisma.videoFile.findMany({ where: { id: { in: largest.map((file) => file.id) } }, omit: listOmits, include: fileIncludes() });
    const byId = new Map((await attachCategoryKeys(records)).map((file) => [file.id, file]));
    return {
      total: inside.length,
      totalBytes: inside.reduce((sum, file) => sum + file.sizeBytes, 0),
      files: largest.flatMap((file) => (byId.has(file.id) ? [serializeFile(byId.get(file.id)!, 0)] : []))
    };
  });

  app.put("/api/folder-groups/exclusions", { preHandler: requireWebAuth }, async (request) => {
    const body = folderGroupExclusionsSchema.parse(request.body);
    // Keep one display spelling per normalized name.
    const byKey = new Map<string, string>();
    for (const name of body.names) {
      const key = normalizeFolderName(name);
      if (key && !byKey.has(key)) byKey.set(key, name);
    }
    const names = [...byKey.values()].sort((left, right) => left.localeCompare(right));
    await prisma.appSetting.upsert({
      where: { key: folderGroupExclusionsKey },
      create: { key: folderGroupExclusionsKey, value: JSON.stringify(names) },
      update: { value: JSON.stringify(names) }
    });
    await recordAction({ action: "folder-groups.exclusions", actorType: "web", actorId: "admin", result: { count: names.length } });
    return { excludedNames: names };
  });

  app.get("/api/admin/maintenance", { preHandler: requireWebAuth }, async () => {
    const now = Date.now();
    const errorCutoff = new Date(now - env.AGENT_ERROR_RETENTION_DAYS * 86_400_000);
    const auditCutoff = new Date(now - env.ACTION_AUDIT_RETENTION_DAYS * 86_400_000);
    const scanCutoff = new Date(now - env.SCAN_RETENTION_DAYS * 86_400_000);
    const [agentErrors, auditActions, scans, eligibleErrors, eligibleActions, eligibleScans] = await prisma.$transaction([
      prisma.agentError.count(),
      prisma.actionAudit.count(),
      prisma.scan.count(),
      prisma.agentError.count({ where: { createdAt: { lt: errorCutoff } } }),
      prisma.actionAudit.count({ where: { createdAt: { lt: auditCutoff } } }),
      prisma.scan.count({ where: { status: { not: "running" }, finishedAt: { lt: scanCutoff } } })
    ]);
    return {
      retentionDays: {
        agentErrors: env.AGENT_ERROR_RETENTION_DAYS,
        auditActions: env.ACTION_AUDIT_RETENTION_DAYS,
        scans: env.SCAN_RETENTION_DAYS
      },
      totals: { agentErrors, auditActions, scans },
      eligible: { agentErrors: eligibleErrors, auditActions: eligibleActions, scans: eligibleScans }
    };
  });

  app.post("/api/admin/maintenance/prune", { preHandler: requireWebAuth }, async () => {
    const now = Date.now();
    const [agentErrors, auditActions, scans] = await prisma.$transaction([
      prisma.agentError.deleteMany({ where: { createdAt: { lt: new Date(now - env.AGENT_ERROR_RETENTION_DAYS * 86_400_000) } } }),
      prisma.actionAudit.deleteMany({ where: { createdAt: { lt: new Date(now - env.ACTION_AUDIT_RETENTION_DAYS * 86_400_000) } } }),
      prisma.scan.deleteMany({ where: { status: { not: "running" }, finishedAt: { lt: new Date(now - env.SCAN_RETENTION_DAYS * 86_400_000) } } })
    ]);
    await recordAction({
      action: "maintenance.prune",
      actorType: "web",
      actorId: "admin",
      result: { agentErrors: agentErrors.count, auditActions: auditActions.count, scans: scans.count }
    });
    return { ok: true, removed: { agentErrors: agentErrors.count, auditActions: auditActions.count, scans: scans.count } };
  });

  app.patch("/api/files/:id/curation", { preHandler: requireWebAuth }, async (request, reply) => {
    const { id } = fileParamsSchema.parse(request.params);
    const body = z.object({ curationStatus: curationStatusSchema }).parse(request.body);
    if (body.curationStatus !== "none") {
      const category = await prisma.curationCategory.findUnique({ where: { key: body.curationStatus } });
      if (!category) return reply.code(400).send({ message: "Unknown category" });
    }
    const protectedUnlocked = isProtectedFolderUnlocked(request);
    const current = await prisma.videoFile.findUnique({ where: { id } });
    if (!current || !current.isPresent) return reply.code(404).send({ message: "File not found" });
    if (isHiddenSystemPath(current.relativePath)) return reply.code(404).send({ message: "File not found" });
    if (isProtectedPath(current.relativePath) && !protectedUnlocked) {
      return reply.code(403).send({ message: "PIN required" });
    }

    await prisma.videoFile.update({
      where: { id },
      data: { curationStatus: body.curationStatus }
    });
    await prisma.$executeRaw(Prisma.sql`
      UPDATE "VideoFile"
      SET "reviewedAt" = ${body.curationStatus === "keep" || body.curationStatus === "delete" ? new Date() : null}
      WHERE "id" = ${id}::uuid
    `);
    if (body.curationStatus !== "none") {
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO "VideoFileCategory" ("videoFileId", "categoryKey")
        VALUES (${id}::uuid, ${body.curationStatus})
        ON CONFLICT DO NOTHING
      `);
    }

    const file = await prisma.videoFile.findUniqueOrThrow({
      where: { id },
      include: fileIncludes()
    });
    const [fileWithCategories] = await attachCategoryKeys([file]);

    const duplicateCount = isProtectedPath(file.relativePath)
      ? 0
      : await prisma.videoFile.count({ where: duplicateEligibleWhere({ sizeBytes: file.sizeBytes }) });

    return { file: serializeFile(fileWithCategories, duplicateCount) };
  });

  app.patch("/api/files/batch/categories/:key", { preHandler: requireWebAuth }, async (request, reply) => {
    const { key } = z.object({ key: categoryKeySchema }).parse(request.params);
    const body = fileBatchCategorySchema.parse(request.body);
    const uniqueIds = [...new Set(body.fileIds)];
    const category = await prisma.curationCategory.findUnique({ where: { key } });
    if (!category) return reply.code(400).send({ message: "Unknown category" });

    const protectedUnlocked = isProtectedFolderUnlocked(request);
    const currentFiles = await prisma.videoFile.findMany({
      where: { id: { in: uniqueIds }, isPresent: true },
      select: { id: true, relativePath: true, sizeBytes: true, curationStatus: true }
    });
    if (currentFiles.length !== uniqueIds.length) {
      return reply.code(404).send({ message: "One or more files were not found" });
    }
    if (currentFiles.some((file) => isHiddenSystemPath(file.relativePath))) {
      return reply.code(404).send({ message: "One or more files were not found" });
    }
    if (!protectedUnlocked && currentFiles.some((file) => isProtectedPath(file.relativePath))) {
      return reply.code(403).send({ message: "PIN required" });
    }

    if (body.enabled) {
      if (key === "download") {
        await queueDownloadsForFileIds(uniqueIds, "manual");
      } else {
        await prisma.$transaction([
          prisma.$executeRaw(Prisma.sql`
            INSERT INTO "VideoFileCategory" ("videoFileId", "categoryKey")
            SELECT selected."id", ${key}
            FROM unnest(${uniqueIds}::uuid[]) AS selected("id")
            ON CONFLICT DO NOTHING
          `),
          ...(key === "keep" || key === "delete"
            ? [
                prisma.videoFile.updateMany({
                  where: { id: { in: uniqueIds } },
                  data: { curationStatus: key }
                }),
                prisma.$executeRaw(Prisma.sql`
                  UPDATE "VideoFile"
                  SET "reviewedAt" = ${new Date()}
                  WHERE "id" = ANY(${uniqueIds}::uuid[])
                `)
              ]
            : [])
        ]);
      }
    } else {
      await prisma.$transaction([
        prisma.$executeRaw(Prisma.sql`
          DELETE FROM "VideoFileCategory"
          WHERE "videoFileId" = ANY(${uniqueIds}::uuid[]) AND "categoryKey" = ${key}
        `),
        ...(key === "keep" || key === "delete"
          ? [
              prisma.videoFile.updateMany({
                where: { id: { in: uniqueIds }, curationStatus: key },
                data: { curationStatus: "none" }
              }),
              prisma.$executeRaw(Prisma.sql`
                UPDATE "VideoFile"
                SET "reviewedAt" = NULL
                WHERE "id" = ANY(${uniqueIds}::uuid[]) AND "curationStatus" = 'none'
              `)
            ]
          : [])
      ]);
      if (key === "download") await removeQueuedDownloadsForFileIds(uniqueIds);
    }

    const files = await prisma.videoFile.findMany({
      where: { id: { in: uniqueIds }, isPresent: true },
      include: fileIncludes()
    });
    const filesWithCategories = await attachCategoryKeys(files);
    const sizes = [...new Set(files.map((file) => file.sizeBytes.toString()))].map((value) => BigInt(value));
    const duplicateCounts = sizes.length
      ? await prisma.videoFile.groupBy({
          by: ["sizeBytes"],
          where: duplicateEligibleWhere({ sizeBytes: { in: sizes } }),
          _count: { _all: true }
        })
      : [];
    const duplicateCountBySize = new Map(duplicateCounts.map((item) => [item.sizeBytes.toString(), item._count._all]));

    return {
      files: filesWithCategories.map((file) =>
        serializeFile(file, isProtectedPath(file.relativePath) ? 0 : (duplicateCountBySize.get(file.sizeBytes.toString()) ?? 0))
      )
    };
  });

  // Files with a read problem, read again on the next scan of their drive: the Companion gets
  // them with the scan index and takes them off its list of files at risk.
  app.post("/api/files/read-retry", { preHandler: requireWebAuth }, async (request, reply) => {
    const body = z.union([
      z.object({ fileIds: z.array(z.string().uuid()).min(1).max(500) }),
      z.object({ diskId: z.string().uuid() })
    ]).parse(request.body);
    const where: Prisma.VideoFileWhereInput = "diskId" in body
      ? { ...readProblemWhere, diskId: body.diskId }
      : { ...readProblemWhere, id: { in: [...new Set(body.fileIds)] } };
    if ("fileIds" in body && !isProtectedFolderUnlocked(request)) {
      const files = await prisma.videoFile.findMany({ where, select: { relativePath: true } });
      if (files.some((file) => isProtectedPath(file.relativePath))) return reply.code(403).send({ message: "PIN required" });
    }
    const updated = await prisma.videoFile.updateMany({ where, data: { readRetryAt: new Date() } });
    await recordAction({
      action: "file.read_retry",
      actorType: "web",
      actorId: "admin",
      requestId: request.id,
      diskId: "diskId" in body ? body.diskId : undefined,
      target: "diskId" in body ? "disk" : `${body.fileIds.length} file(s)`,
      result: { requested: updated.count }
    });
    return { requested: updated.count };
  });

  app.post("/api/files/batch/thumbnails/regenerate", { preHandler: requireWebAuth }, async (request, reply) => {
    const body = thumbnailRegenerationSchema.parse(request.body);
    const uniqueIds = [...new Set(body.fileIds)];
    const protectedUnlocked = isProtectedFolderUnlocked(request);
    const files = await prisma.videoFile.findMany({
      where: { id: { in: uniqueIds }, isPresent: true },
      select: {
        id: true,
        relativePath: true,
        disk: { select: { id: true, volumeId: true } },
        thumbnails: { select: { relativePath: true } }
      }
    });

    if (files.length !== uniqueIds.length) {
      return reply.code(404).send({ message: "One or more files were not found" });
    }
    if (files.some((file) => isHiddenSystemPath(file.relativePath))) {
      return reply.code(404).send({ message: "One or more files were not found" });
    }
    if (!protectedUnlocked && files.some((file) => isProtectedPath(file.relativePath))) {
      return reply.code(403).send({ message: "PIN required" });
    }

    await prisma.thumbnail.deleteMany({ where: { videoFileId: { in: uniqueIds } } });

    const thumbnailsBaseDir = path.resolve(env.THUMBNAILS_DIR);
    let removedFiles = 0;
    for (const file of files) {
      for (const thumbnail of file.thumbnails) {
        const thumbnailPath = path.resolve(thumbnailsBaseDir, ...thumbnail.relativePath.split("/"));
        if (!thumbnailPath.startsWith(`${thumbnailsBaseDir}${path.sep}`)) continue;
        try {
          await fs.rm(thumbnailPath, { force: true });
          removedFiles += 1;
        } catch {
          // Removing the database records is enough for the repair queue to regenerate them.
        }
      }
    }

    return {
      ok: true,
      queued: files.length,
      removedFiles,
      diskIds: [...new Set(files.map((file) => file.disk.volumeId ?? file.disk.id))]
    };
  });

  app.patch("/api/files/:id/categories/:key", { preHandler: requireWebAuth }, async (request, reply) => {
    const { id, key } = z.object({ id: z.string().uuid(), key: categoryKeySchema }).parse(request.params);
    const body = fileCategoryToggleSchema.parse(request.body);
    const category = await prisma.curationCategory.findUnique({ where: { key } });
    if (!category) return reply.code(400).send({ message: "Unknown category" });

    const protectedUnlocked = isProtectedFolderUnlocked(request);
    const current = await prisma.videoFile.findUnique({ where: { id } });
    if (!current || !current.isPresent) return reply.code(404).send({ message: "File not found" });
    if (isHiddenSystemPath(current.relativePath)) return reply.code(404).send({ message: "File not found" });
    if (isProtectedPath(current.relativePath) && !protectedUnlocked) {
      return reply.code(403).send({ message: "PIN required" });
    }

    if (body.enabled) {
      if (key === "download") {
        await queueDownloadsForFileIds([id], "manual");
      } else {
        await prisma.$executeRaw(Prisma.sql`
          INSERT INTO "VideoFileCategory" ("videoFileId", "categoryKey")
          VALUES (${id}::uuid, ${key})
          ON CONFLICT DO NOTHING
        `);
        if (key === "keep" || key === "delete") {
          await prisma.videoFile.update({ where: { id }, data: { curationStatus: key } });
          await prisma.$executeRaw(Prisma.sql`
            UPDATE "VideoFile"
            SET "reviewedAt" = ${new Date()}
            WHERE "id" = ${id}::uuid
          `);
        }
      }
    } else {
      await prisma.$executeRaw(Prisma.sql`
        DELETE FROM "VideoFileCategory"
        WHERE "videoFileId" = ${id}::uuid AND "categoryKey" = ${key}
      `);
      if (key === "download") await removeQueuedDownloadsForFileIds([id]);
      if (current.curationStatus === key) {
        await prisma.videoFile.update({ where: { id }, data: { curationStatus: "none" } });
        await prisma.$executeRaw(Prisma.sql`
          UPDATE "VideoFile"
          SET "reviewedAt" = NULL
          WHERE "id" = ${id}::uuid
        `);
      }
    }

    const file = await prisma.videoFile.findUniqueOrThrow({
      where: { id },
      include: fileIncludes()
    });
    const [fileWithCategories] = await attachCategoryKeys([file]);
    const duplicateCount = isProtectedPath(file.relativePath)
      ? 0
      : await prisma.videoFile.count({ where: duplicateEligibleWhere({ sizeBytes: file.sizeBytes }) });

    return { file: serializeFile(fileWithCategories, duplicateCount) };
  });

  app.get("/api/review/summary", { preHandler: requireWebAuth }, async (request) => {
    const query = diskIdsQuerySchema.parse(request.query);
    const diskFilterRequested = query.diskIds !== undefined;
  const diskIds = commaList(query.diskIds);
    const protectedUnlocked = isProtectedFolderUnlocked(request);
    const pendingWhere: Prisma.VideoFileWhereInput = {
      curationStatus: { notIn: ["keep", "delete"] }
    };
    if (diskFilterRequested) pendingWhere.diskId = { in: diskIds };
    applyHiddenPathFilter(pendingWhere);
    if (!protectedUnlocked) {
      applyProtectedPathFilter(pendingWhere);
    }

    const [pendingTotal, markedToday, markedLast7Days, freedBytes, pendingFiles, recentIds] = await Promise.all([
      prisma.videoFile.count({ where: pendingWhere }),
      countReviewedToday(protectedUnlocked, diskIds, diskFilterRequested),
      countReviewedLast7Days(protectedUnlocked, diskIds, diskFilterRequested),
      appMetricValue("review_freed_bytes"),
      prisma.videoFile.findMany({
        where: pendingWhere,
        omit: listOmits,
        include: fileIncludes(),
        orderBy: { updatedAt: "desc" },
        take: 24
      }),
      recentReviewedIds(protectedUnlocked, 24, diskIds, diskFilterRequested)
    ]);
    const recentOrder = new Map(recentIds.map((id, index) => [id, index]));
    const recentFiles = recentIds.length
      ? (await prisma.videoFile.findMany({
          where: { id: { in: recentIds } },
          omit: listOmits,
          include: fileIncludes()
        })).sort((a, b) => (recentOrder.get(a.id) ?? 0) - (recentOrder.get(b.id) ?? 0))
      : [];

    const [pendingWithCategories, recentWithCategories] = await Promise.all([
      attachCategoryKeys(pendingFiles),
      attachCategoryKeys(recentFiles)
    ]);

    return {
      pendingTotal,
      markedToday,
      markedLast7Days,
      freedBytes,
      pending: pendingWithCategories.map((file) => serializeFile(file, 0)),
      recent: recentWithCategories.map((file) => serializeFile(file, 0))
    };
  });

  app.get("/api/review/recoverable-space", { preHandler: requireWebAuth }, async (request) => {
    const protectedUnlocked = isProtectedFolderUnlocked(request);
    const rows = await prisma.$queryRaw<Array<{
      diskId: string;
      diskName: string;
      driveLetter: string | null;
      volumeLabel: string | null;
      totalBytes: bigint | null;
      fileCount: bigint;
      recoverableBytes: bigint;
    }>>(Prisma.sql`
      SELECT
        d."id"::text AS "diskId",
        d."name" AS "diskName",
        d."driveLetter" AS "driveLetter",
        d."volumeLabel" AS "volumeLabel",
        d."totalBytes" AS "totalBytes",
        COUNT(v."id")::bigint AS "fileCount",
        COALESCE(SUM(v."sizeBytes"), 0)::bigint AS "recoverableBytes"
      FROM "Disk" d
      INNER JOIN "VideoFile" v ON v."diskId" = d."id"
      WHERE v."curationStatus" = 'delete'
        AND v."isPresent" = TRUE
        AND NOT (
          v."relativePath" ILIKE '$RECYCLE.BIN'
          OR v."relativePath" ILIKE '$RECYCLE.BIN/%'
          OR v."relativePath" ILIKE '$RECYCLE.BIN\\%'
          OR v."relativePath" ILIKE 'System Volume Information'
          OR v."relativePath" ILIKE 'System Volume Information/%'
          OR v."relativePath" ILIKE 'System Volume Information\\%'
        )
        ${protectedPathSql(Prisma.sql`v."relativePath"`, protectedUnlocked)}
      GROUP BY d."id", d."name", d."driveLetter", d."volumeLabel", d."totalBytes"
      ORDER BY "recoverableBytes" DESC, "fileCount" DESC, d."name" ASC
    `);

    const disks = rows.map((row) => ({
      diskId: row.diskId,
      diskName: row.diskName,
      driveLetter: row.driveLetter,
      volumeLabel: row.volumeLabel,
      totalBytes: row.totalBytes == null ? null : Number(row.totalBytes),
      fileCount: Number(row.fileCount),
      recoverableBytes: Number(row.recoverableBytes)
    }));
    const totalRecoverableBytes = disks.reduce((sum, disk) => sum + disk.recoverableBytes, 0);

    return { totalRecoverableBytes, disks };
  });

  app.get("/api/review/deletions", { preHandler: requireWebAuth }, async (request) => {
    const { limit } = deletionHistoryQuerySchema.parse(request.query);
    const protectedUnlocked = isProtectedFolderUnlocked(request);
    const pendingWhere: Prisma.VideoFileWhereInput = { curationStatus: "delete" };
    applyHiddenPathFilter(pendingWhere);
    if (!protectedUnlocked) applyProtectedPathFilter(pendingWhere);

    const [presence, pendingTotal, bucketPending, pendingFiles, recentRecords, recordSummary] = await Promise.all([
      companionPresence(),
      prisma.videoFile.count({ where: pendingWhere }),
      // Of those, the ones in S3 buckets: the scanner deletes them, with or without a Companion.
      prisma.videoFile.count({ where: { AND: [pendingWhere, { disk: { kind: "s3", storageBucket: { isNot: null } } }] } }),
      prisma.videoFile.findMany({
        where: pendingWhere,
        select: {
          id: true,
          diskId: true,
          filename: true,
          relativePath: true,
          sizeBytes: true,
          reviewedAt: true,
          updatedAt: true,
          disk: { select: { name: true, driveLetter: true, kind: true } }
        },
        orderBy: [{ reviewedAt: "desc" }, { updatedAt: "desc" }],
        take: limit
      }),
      prisma.deletionRecord.findMany({
        where: protectedUnlocked || currentProtectedPatterns().length === 0
          ? undefined
          : { NOT: { OR: currentProtectedPatterns().map((pattern) => ({ relativePath: { contains: pattern, mode: "insensitive" } })) } },
        orderBy: { attemptedAt: "desc" },
        take: limit
      }),
      prisma.$queryRaw<Array<{ status: string; count: bigint; sizeBytes: bigint }>>(Prisma.sql`
        SELECT "status", COUNT(*)::bigint AS "count", COALESCE(SUM("sizeBytes"), 0)::bigint AS "sizeBytes"
        FROM "DeletionRecord"
        WHERE NOT (
          "relativePath" ILIKE '$RECYCLE.BIN'
          OR "relativePath" ILIKE '$RECYCLE.BIN/%'
          OR "relativePath" ILIKE '$RECYCLE.BIN\\%'
          OR "relativePath" ILIKE 'System Volume Information'
          OR "relativePath" ILIKE 'System Volume Information/%'
          OR "relativePath" ILIKE 'System Volume Information\\%'
        )
        ${protectedPathSql(Prisma.sql`"relativePath"`, protectedUnlocked)}
        GROUP BY "status"
      `)
    ]);

    const pendingIds = pendingFiles.map((file) => file.id);
    const failedForPending = pendingIds.length > 0
      ? await prisma.deletionRecord.findMany({
          where: { videoFileId: { in: pendingIds }, status: "failed" }
        })
      : [];
    const recordsByVideoId = new Map(
      [...recentRecords, ...failedForPending].map((record) => [record.videoFileId, record])
    );
    const connectedDiskIds = new Set(presence.mountedDiskIds);
    // Buckets are never "connected": the history says they are S3 instead.
    const bucketDiskIds = new Set((await prisma.disk.findMany({ where: { kind: "s3" }, select: { id: true } })).map((disk) => disk.id));

    const pendingEntries = pendingFiles.map((file) => {
      const failed = recordsByVideoId.get(file.id);
      // A new explicit delete mark is a conscious retry. Keep the older record
      // for audit, but show the current queue state as pending until it fails again.
      const failedAfterLatestRequest = Boolean(
        failed && (!file.reviewedAt || failed.attemptedAt >= file.reviewedAt)
      );
      return {
        id: failed?.id ?? `pending-${file.id}`,
        videoFileId: file.id,
        diskId: file.diskId,
        diskName: file.disk.name,
        driveLetter: file.disk.driveLetter,
        filename: file.filename,
        relativePath: file.relativePath,
        sizeBytes: Number(file.sizeBytes),
        status: failedAfterLatestRequest ? "failed" : "pending",
        requestedAt: file.reviewedAt ?? file.updatedAt,
        attemptedAt: failedAfterLatestRequest ? failed?.attemptedAt ?? null : null,
        completedAt: null,
        errorMessage: failedAfterLatestRequest ? failed?.errorMessage ?? null : null,
        connected: connectedDiskIds.has(file.diskId),
        objectStorage: file.disk.kind === "s3"
      };
    });
    const pendingIdSet = new Set(pendingIds);
    const historicalEntries = recentRecords
      .filter((record) => !pendingIdSet.has(record.videoFileId))
      .filter((record) => !isHiddenSystemPath(record.relativePath))
      .map((record) => ({
        id: record.id,
        videoFileId: record.videoFileId,
        diskId: record.diskId,
        diskName: record.diskName,
        driveLetter: null,
        filename: record.filename,
        relativePath: record.relativePath,
        sizeBytes: Number(record.sizeBytes),
        status: record.status,
        requestedAt: record.requestedAt,
        attemptedAt: record.attemptedAt,
        completedAt: record.completedAt,
        errorMessage: record.errorMessage,
        connected: record.diskId ? connectedDiskIds.has(record.diskId) : false,
        objectStorage: record.diskId ? bucketDiskIds.has(record.diskId) : false
      }));
    const entries = [...pendingEntries, ...historicalEntries]
      .sort((a, b) => {
        const aDate = a.completedAt ?? a.attemptedAt ?? a.requestedAt;
        const bDate = b.completedAt ?? b.attemptedAt ?? b.requestedAt;
        return (bDate?.getTime() ?? 0) - (aDate?.getTime() ?? 0);
      })
      .slice(0, limit);
    const summaryByStatus = new Map(recordSummary.map((item) => [item.status, item]));

    return {
      companionOnline: presence.online,
      connectedDiskCount: presence.mountedDiskCount,
      summary: {
        pending: pendingTotal,
        bucketPending,
        deleted: Number(summaryByStatus.get("deleted")?.count ?? 0n),
        missing: Number(summaryByStatus.get("missing")?.count ?? 0n),
        failed: Number(summaryByStatus.get("failed")?.count ?? 0n),
        deletedBytes: Number(summaryByStatus.get("deleted")?.sizeBytes ?? 0n)
      },
      entries
    };
  });

  app.post("/api/review/deletions/process", { preHandler: requireWebAuth }, async (_request, reply) => {
    const [presence, bucketDeletions] = await Promise.all([
      companionPresence(),
      // Marked videos in S3 buckets: the scanner deletes them, no Companion needed.
      prisma.videoFile.count({ where: { curationStatus: "delete", disk: { kind: "s3", storageBucket: { isNot: null } } } })
    ]);
    const companionReady = presence.online && presence.mountedDiskCount > 0;
    if (!companionReady && bucketDeletions === 0) {
      return reply.code(409).send({ message: presence.online ? "No connected disks" : "Companion is offline" });
    }

    const requestedAt = Date.now();
    if (companionReady) await setAppMetricValue("delete_process_requested_at", BigInt(requestedAt));
    if (bucketDeletions > 0) await setAppMetricValue(bucketDeletionRequestKey, BigInt(requestedAt));
    return { ok: true, requestedAt, connectedDiskCount: companionReady ? presence.mountedDiskCount : 0, bucketDeletions };
  });

  app.get("/api/review/recent", { preHandler: requireWebAuth }, async (request) => {
    const query = diskIdsQuerySchema.parse(request.query);
    const diskFilterRequested = query.diskIds !== undefined;
  const diskIds = commaList(query.diskIds);
    const protectedUnlocked = isProtectedFolderUnlocked(request);
    const recentIds = await recentReviewedIds(protectedUnlocked, 24, diskIds, diskFilterRequested);
    const recentOrder = new Map(recentIds.map((id, index) => [id, index]));
    const files = recentIds.length
      ? (await prisma.videoFile.findMany({
          where: { id: { in: recentIds } },
          include: fileIncludes()
        })).sort((a, b) => (recentOrder.get(a.id) ?? 0) - (recentOrder.get(b.id) ?? 0))
      : [];

    const filesWithCategories = await attachCategoryKeys(files);
    return { files: filesWithCategories.map((file) => serializeFile(file, 0)) };
  });

  app.get("/api/review/next", { preHandler: requireWebAuth }, async (request) => {
    const query = reviewNextQuerySchema.parse(request.query);
    const diskFilterRequested = query.diskIds !== undefined;
  const diskIds = commaList(query.diskIds);
    const protectedUnlocked = isProtectedFolderUnlocked(request);
    const where: Prisma.VideoFileWhereInput = {
      curationStatus: { notIn: ["keep", "delete"] }
    };
    if (query.excludeId) where.id = { not: query.excludeId };
    if (diskFilterRequested) where.diskId = { in: diskIds };
    applyHiddenPathFilter(where);
    if (!protectedUnlocked) applyProtectedPathFilter(where);

    const total = await prisma.videoFile.count({ where });
    if (total === 0) return { file: null, remaining: 0 };

    const pivot = randomUUID();
    const file = await prisma.videoFile.findFirst({
      where: { AND: [where, { id: { gte: pivot } }] },
      include: fileIncludes(),
      orderBy: { id: "asc" }
    }) ?? await prisma.videoFile.findFirst({
      where: { AND: [where, { id: { lt: pivot } }] },
      include: fileIncludes(),
      orderBy: { id: "asc" }
    });

    return {
      file: file ? serializeFile((await attachCategoryKeys([file]))[0], 0) : null,
      remaining: total
    };
  });

  app.get("/api/downloads/summary", { preHandler: requireWebAuth }, async (request) => {
    const query = diskIdsQuerySchema.parse(request.query);
  const diskIds = commaList(query.diskIds);
    const protectedUnlocked = isProtectedFolderUnlocked(request);
    const diskFilter = diskIds.length > 0
      ? Prisma.sql`AND v."diskId" IN (${Prisma.join(diskIds.map((id) => Prisma.sql`${id}::uuid`))})`
      : Prisma.empty;
    const visibleSql = Prisma.sql`
      AND v."isPresent" = TRUE
      AND NOT (
        v."relativePath" ILIKE '$RECYCLE.BIN'
        OR v."relativePath" ILIKE '$RECYCLE.BIN/%'
        OR v."relativePath" ILIKE '$RECYCLE.BIN\\%'
        OR v."relativePath" ILIKE 'System Volume Information'
        OR v."relativePath" ILIKE 'System Volume Information/%'
        OR v."relativePath" ILIKE 'System Volume Information\\%'
      )
      ${protectedPathSql(Prisma.sql`v."relativePath"`, protectedUnlocked)}
    `;
    const [pausedValue, statusCounts, totalRows, entries] = await Promise.all([
      appMetricValue("download_queue_paused"),
      prisma.$queryRaw<Array<{ status: string; count: bigint }>>(Prisma.sql`
        SELECT dq."status", COUNT(*)::bigint AS "count"
        FROM "DownloadQueue" dq
        INNER JOIN "VideoFile" v ON v."id" = dq."videoFileId"
        WHERE TRUE
          ${diskFilter}
          ${visibleSql}
        GROUP BY dq."status"
        ORDER BY dq."status" ASC
      `),
      prisma.$queryRaw<Array<{ pendingBytes: bigint }>>(Prisma.sql`
        SELECT COALESCE(SUM(v."sizeBytes"), 0)::bigint AS "pendingBytes"
        FROM "DownloadQueue" dq
        INNER JOIN "VideoFile" v ON v."id" = dq."videoFileId"
        WHERE dq."status" IN ('queued', 'downloading')
          ${diskFilter}
          ${visibleSql}
      `),
      prisma.$queryRaw<Array<{
        id: string;
        videoFileId: string;
        status: string;
        source: string;
        requestedAt: Date;
        startedAt: Date | null;
        completedAt: Date | null;
        destinationPath: string | null;
        downloadedTag: string | null;
        errorMessage: string | null;
        progressBytes: bigint;
        progressUpdatedAt: Date | null;
      }>>(Prisma.sql`
        SELECT
          dq."id"::text AS "id",
          dq."videoFileId"::text AS "videoFileId",
          dq."status",
          dq."source",
          dq."requestedAt",
          dq."startedAt",
          dq."completedAt",
          dq."destinationPath",
          dq."downloadedTag",
          dq."errorMessage",
          dq."progressBytes",
          dq."progressUpdatedAt"
        FROM "DownloadQueue" dq
        INNER JOIN "VideoFile" v ON v."id" = dq."videoFileId"
        WHERE TRUE
          ${diskFilter}
          ${visibleSql}
        ORDER BY
          CASE dq."status"
            WHEN 'downloading' THEN 1
            WHEN 'queued' THEN 2
            WHEN 'failed' THEN 3
            ELSE 4
          END,
          dq."requestedAt" DESC
        LIMIT 120
      `)
    ]);

    const fileIds = entries.map((entry) => entry.videoFileId);
    const files = fileIds.length
      ? await prisma.videoFile.findMany({
          where: { id: { in: fileIds } },
          include: fileIncludes()
        })
      : [];
    const filesWithCategories = await attachCategoryKeys(files);
    const filesById = new Map(filesWithCategories.map((file) => [file.id, file]));
    return {
      paused: pausedValue > 0,
      counts: Object.fromEntries(statusCounts.map((item) => [item.status, Number(item.count)])),
      pendingBytes: Number(totalRows[0]?.pendingBytes ?? 0n),
      entries: entries.flatMap((entry) => {
        const file = filesById.get(entry.videoFileId);
        if (!file) return [];
        return [{
          id: entry.id,
          status: entry.status,
          source: entry.source,
          requestedAt: entry.requestedAt,
          startedAt: entry.startedAt,
          completedAt: entry.completedAt,
          destinationPath: entry.destinationPath,
          downloadedTag: entry.downloadedTag,
          errorMessage: entry.errorMessage,
          progressBytes: Number(entry.progressBytes),
          progressUpdatedAt: entry.progressUpdatedAt,
          file: serializeFile({
            ...file,
            downloadQueue: entry
          }, 0)
        }];
      })
    };
  });

  app.patch("/api/downloads/pause", { preHandler: requireWebAuth }, async (request) => {
    const body = downloadPauseSchema.parse(request.body);
    await setAppMetricValue("download_queue_paused", body.paused ? 1n : 0n);
    return { ok: true, paused: body.paused };
  });

  app.post("/api/downloads/process", { preHandler: requireWebAuth }, async (_request, reply) => {
    const [presence, paused] = await Promise.all([
      companionPresence(),
      appMetricValue("download_queue_paused")
    ]);
    if (!presence.online) return reply.code(409).send({ message: "Companion is offline" });
    // Videos in S3 buckets come through the server: they need the Companion, not a connected drive.
    const bucketDownloads = presence.mountedDiskCount === 0
      ? await prisma.downloadQueue.count({ where: { status: "queued", videoFile: { disk: { kind: "s3" } } } })
      : 0;
    if (presence.mountedDiskCount === 0 && bucketDownloads === 0) return reply.code(409).send({ message: "No connected disks" });
    if (paused > 0) return reply.code(409).send({ message: "Download queue is paused" });

    const requestedAt = Date.now();
    await setAppMetricValue("download_process_requested_at", BigInt(requestedAt));
    return { ok: true, requestedAt, connectedDiskCount: presence.mountedDiskCount };
  });

  app.delete("/api/downloads/queue", { preHandler: requireWebAuth }, async (request) => {
    const idempotencyKey = requestIdempotencyKey(request);
    const { value, replayed } = await runIdempotentAction({
      action: "download.queue.clear",
      actorType: "web",
      actorId: "admin",
      requestId: request.id,
      idempotencyKey
    }, async () => {
      const rows = await prisma.$queryRaw<Array<{ videoFileId: string }>>(Prisma.sql`
      SELECT "videoFileId"::text AS "videoFileId"
      FROM "DownloadQueue"
      WHERE "status" IN ('queued', 'failed')
      `);
      const ids = rows.map((row) => row.videoFileId);
      if (ids.length === 0) return { ok: true, cleared: 0 };

      await prisma.$transaction([
        prisma.$executeRaw(Prisma.sql`
          DELETE FROM "VideoFileCategory"
          WHERE "videoFileId" = ANY(${ids}::uuid[]) AND "categoryKey" = 'download'
        `),
        prisma.$executeRaw(Prisma.sql`
          DELETE FROM "DownloadQueue"
          WHERE "videoFileId" = ANY(${ids}::uuid[]) AND "status" IN ('queued', 'failed')
        `)
      ]);

      return { ok: true, cleared: ids.length };
    });
    return { ...value, replayed };
  });

  app.delete("/api/downloads/history", { preHandler: requireWebAuth }, async (request) => {
    const { value, replayed } = await runIdempotentAction({
      action: "download.history.clear",
      actorType: "web",
      actorId: "admin",
      requestId: request.id,
      idempotencyKey: requestIdempotencyKey(request)
    }, async () => {
      const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      DELETE FROM "DownloadQueue"
      WHERE "status" = 'done'
      RETURNING "id"::text AS "id"
      `);

      return { ok: true, cleared: rows.length };
    });
    return { ...value, replayed };
  });

  app.post("/api/downloads/queue/remove", { preHandler: requireWebAuth }, async (request) => {
    const body = downloadQueueRemoveSchema.parse(request.body);
    const uniqueIds = [...new Set(body.queueIds)];
    const rows = await prisma.$queryRaw<Array<{ id: string; videoFileId: string }>>(Prisma.sql`
      SELECT "id"::text AS "id", "videoFileId"::text AS "videoFileId"
      FROM "DownloadQueue"
      WHERE "id" = ANY(${uniqueIds}::uuid[]) AND "status" IN ('queued', 'failed')
    `);
    if (rows.length === 0) return { ok: true, removed: 0, skipped: uniqueIds.length };

    const removableQueueIds = rows.map((row) => row.id);
    const removableFileIds = rows.map((row) => row.videoFileId);
    await prisma.$transaction([
      prisma.$executeRaw(Prisma.sql`
        DELETE FROM "VideoFileCategory"
        WHERE "videoFileId" = ANY(${removableFileIds}::uuid[]) AND "categoryKey" = 'download'
      `),
      prisma.$executeRaw(Prisma.sql`
        DELETE FROM "DownloadQueue"
        WHERE "id" = ANY(${removableQueueIds}::uuid[]) AND "status" IN ('queued', 'failed')
      `)
    ]);

    return { ok: true, removed: rows.length, skipped: uniqueIds.length - rows.length };
  });

  app.post("/api/downloads/queue", { preHandler: requireWebAuth }, async (request, reply) => {
    const body = downloadQueueSchema.parse(request.body);
    const protectedUnlocked = isProtectedFolderUnlocked(request);
    const files = await prisma.videoFile.findMany({
      where: { id: { in: body.fileIds }, isPresent: true },
      select: { id: true, relativePath: true }
    });
    if (files.length !== new Set(body.fileIds).size) return reply.code(404).send({ message: "One or more files were not found" });
    if (files.some((file) => isHiddenSystemPath(file.relativePath))) return reply.code(404).send({ message: "One or more files were not found" });
    if (!protectedUnlocked && files.some((file) => isProtectedPath(file.relativePath))) return reply.code(403).send({ message: "PIN required" });

    await queueDownloadsForFileIds(files.map((file) => file.id), "manual");
    return { ok: true, queued: files.length };
  });

  app.post("/api/downloads/random", { preHandler: requireWebAuth }, async (request, reply) => {
    const body = randomDownloadSchema.parse(request.body);
    const presence = await companionPresence();
    if (!presence.online) {
      return reply.code(409).send({ message: "Companion is offline" });
    }
    // Buckets come through the server: the Companion downloads them without mounting anything.
    const bucketDiskIds = (await prisma.disk.findMany({ where: { kind: "s3", id: { in: body.diskIds } }, select: { id: true } })).map((disk) => disk.id);
    const mountedDiskIds = new Set([...presence.mountedDiskIds, ...bucketDiskIds]);
    if (body.diskIds.some((diskId) => !mountedDiskIds.has(diskId))) {
      return reply.code(409).send({ message: "One or more selected disks are not connected" });
    }

    const protectedUnlocked = isProtectedFolderUnlocked(request);
    const targetBytes = BigInt(Math.ceil(body.targetGb * 1024 ** 3));
    const rows = await prisma.$queryRaw<Array<{
      id: string;
      sizeBytes: bigint;
    }>>(Prisma.sql`
      SELECT v."id"::text AS "id", v."sizeBytes" AS "sizeBytes"
      FROM "VideoFile" v
      WHERE v."diskId" IN (${Prisma.join(body.diskIds.map((id) => Prisma.sql`${id}::uuid`))})
        AND v."isPresent" = TRUE
        AND NOT EXISTS (
          SELECT 1
          FROM "VideoFileCategory" vc
          WHERE vc."videoFileId" = v."id"
            AND (vc."categoryKey" LIKE 'dl-%' OR vc."categoryKey" = 'download')
        )
        AND NOT EXISTS (
          SELECT 1
          FROM "DownloadQueue" dq
          WHERE dq."videoFileId" = v."id"
            AND dq."status" IN ('queued', 'downloading')
        )
        AND NOT (
          v."relativePath" ILIKE '$RECYCLE.BIN'
          OR v."relativePath" ILIKE '$RECYCLE.BIN/%'
          OR v."relativePath" ILIKE '$RECYCLE.BIN\\%'
          OR v."relativePath" ILIKE 'System Volume Information'
          OR v."relativePath" ILIKE 'System Volume Information/%'
          OR v."relativePath" ILIKE 'System Volume Information\\%'
        )
        ${randomDownloadFolderSql(body.folders)}
        ${protectedPathSql(Prisma.sql`v."relativePath"`, protectedUnlocked)}
      ORDER BY random()
      LIMIT 2000
    `);

    const selectedIds: string[] = [];
    let selectedBytes = 0n;
    for (const row of rows) {
      selectedIds.push(row.id);
      selectedBytes += row.sizeBytes;
      if (selectedBytes >= targetBytes) break;
    }
    if (selectedIds.length > 0) await queueDownloadsForFileIds(selectedIds, "random");

    const files = selectedIds.length > 0
      ? await prisma.videoFile.findMany({
          where: { id: { in: selectedIds } },
          include: fileIncludes()
        })
      : [];
    const order = new Map(selectedIds.map((id, index) => [id, index]));
    const filesWithCategories = await attachCategoryKeys(files.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)));

    return {
      queued: selectedIds.length,
      queuedBytes: Number(selectedBytes),
      files: filesWithCategories.map((file) => serializeFile(file, 0))
    };
  });

  app.get("/api/duplicates/by-size", { preHandler: requireWebAuth }, async (request) => {
    const query = diskIdsQuerySchema.parse(request.query);
  const diskIds = commaList(query.diskIds);
    const detectedGroups = (await eligibleDuplicateGroups(diskIds)).slice(0, maximumDuplicateGroups);
    let remainingFileBudget = maximumDuplicateFilesPerResponse;
    const groups = detectedGroups.flatMap((group) => {
      const fileIds = group.fileIds.slice(0, Math.min(maximumDuplicateFilesPerGroup, remainingFileBudget));
      remainingFileBudget -= fileIds.length;
      return fileIds.length > 1 ? [{ ...group, fileIds }] : [];
    });
    const fileIds = [...new Set(groups.flatMap((group) => group.fileIds))];
    const files = fileIds.length > 0
      ? await prisma.videoFile.findMany({
          where: duplicateEligibleWhere({ id: { in: fileIds } }),
          omit: listOmits,
          include: {
            disk: true,
            thumbnails: { orderBy: { kind: "asc" }, take: 1 }
          },
          orderBy: { filename: "asc" }
        })
      : [];
    const filesWithCategories = await attachCategoryKeys(files);
    const filesById = new Map(filesWithCategories.map((file) => [file.id, file]));

    return {
      groups: groups.map((group) => ({
        key: group.key,
        count: group.count,
        confidence: group.confidence,
        matchType: group.matchType,
        reasons: group.reasons,
        recoverableBytes: group.recoverableBytes,
        files: group.fileIds.flatMap((id) => {
          const file = filesById.get(id);
          return file ? [serializeFile(file, group.count)] : [];
        })
      }))
    };
  });

  app.get("/api/duplicates/recommended-disks", { preHandler: requireWebAuth }, async (request) => {
    const query = diskIdsQuerySchema.parse(request.query);
  const diskIds = commaList(query.diskIds);
    const groups = await eligibleDuplicateGroups(diskIds);
    const [files, presence] = await Promise.all([
      prisma.videoFile.findMany({
        // Only the files in a group take part; the filter stays, in case one has just been moved.
        where: duplicateEligibleWhere({ id: { in: groups.flatMap((group) => group.fileIds) } }),
        select: {
          ...duplicateCandidateSelect,
          diskId: true,
          curationStatus: true,
          categories: {
            where: { categoryKey: { in: ["keep", "delete"] } },
            select: { categoryKey: true }
          },
          disk: {
            select: {
              name: true,
              driveLetter: true,
              volumeLabel: true,
              totalBytes: true,
              atRisk: true
            }
          }
        }
      }),
      companionPresence()
    ]);

    return recommendDuplicateDrives(
      files.map((file) => ({
        id: file.id,
        filename: file.filename,
        sizeBytes: file.sizeBytes,
        durationSeconds: file.durationSeconds,
        width: file.width,
        height: file.height,
        visualFingerprint: file.visualFingerprint,
        diskId: file.diskId,
        diskName: file.disk.name,
        driveLetter: file.disk.driveLetter,
        volumeLabel: file.disk.volumeLabel,
        totalBytes: file.disk.totalBytes,
        diskAtRisk: file.disk.atRisk,
        curationStatus: file.curationStatus,
        categoryKeys: file.categories.map((category) => category.categoryKey)
      })),
      new Set(presence.mountedDiskIds),
      groups
    );
  });

  app.post("/api/duplicates/assisted/decision", { preHandler: requireWebAuth }, async (request, reply) => {
    const body = assistedDuplicateDecisionSchema.parse(request.body);
    const groupFileIds = [...new Set(body.groupFileIds)];
    const candidates = await duplicateCandidates(duplicateEligibleWhere({ id: { in: groupFileIds } }));
    const keepCandidate = candidates.find((file) => file.id === body.keepFileId);
    const deleteCandidate = candidates.find((file) => file.id === body.deleteFileId);
    if (!keepCandidate || !deleteCandidate) {
      return reply.code(404).send({ message: "One or more files were not found" });
    }

    const directlyRelated = compareDuplicateCandidates(keepCandidate, deleteCandidate) != null;
    const transitivelyRelated = findDuplicateGroups(candidates).some((group) =>
      group.fileIds.includes(body.keepFileId) && group.fileIds.includes(body.deleteFileId)
    );
    if (!directlyRelated && !transitivelyRelated) {
      return reply.code(409).send({ message: "Files are no longer duplicate candidates" });
    }

    const categories = await prisma.curationCategory.findMany({
      where: { key: { in: ["keep", "delete"] } },
      select: { key: true }
    });
    if (categories.length !== 2) {
      return reply.code(503).send({ message: "Built-in curation categories are unavailable" });
    }

    const reviewedAt = new Date();
    await prisma.$transaction([
      prisma.$executeRaw(Prisma.sql`
        DELETE FROM "VideoFileCategory"
        WHERE ("videoFileId" = ${body.keepFileId}::uuid AND "categoryKey" = 'delete')
           OR ("videoFileId" = ${body.deleteFileId}::uuid AND "categoryKey" = 'keep')
      `),
      prisma.$executeRaw(Prisma.sql`
        INSERT INTO "VideoFileCategory" ("videoFileId", "categoryKey")
        VALUES (${body.keepFileId}::uuid, 'keep'), (${body.deleteFileId}::uuid, 'delete')
        ON CONFLICT DO NOTHING
      `),
      prisma.videoFile.update({
        where: { id: body.keepFileId },
        data: { curationStatus: "keep", reviewedAt }
      }),
      prisma.videoFile.update({
        where: { id: body.deleteFileId },
        data: { curationStatus: "delete", reviewedAt }
      })
    ]);

    const files = await prisma.videoFile.findMany({
      where: { id: { in: [body.keepFileId, body.deleteFileId] } },
      include: fileIncludes()
    });
    const filesWithCategories = await attachCategoryKeys(files);
    const byId = new Map(filesWithCategories.map((file) => [file.id, file]));

    return {
      keepFile: serializeFile(byId.get(body.keepFileId)!, 2),
      deleteFile: serializeFile(byId.get(body.deleteFileId)!, 2)
    };
  });

  app.get("/api/stats", { preHandler: requireWebAuth }, async (request) => {
    const unlocked = isProtectedFolderUnlocked(request);
    const [diskCount, totals, groups, markedForDeletion, activeTransferJobs] = await Promise.all([
      prisma.disk.count(),
      prisma.$queryRaw<Array<{ files: number; bytes: number }>>(Prisma.sql`
        SELECT COUNT(*)::int AS "files", COALESCE(SUM("sizeBytes"), 0)::float8 AS "bytes"
        FROM "VideoFile" WHERE TRUE ${visibleFilesSql(unlocked)}
      `),
      // Same detection as the Duplicates view, so the counters always match what it lists.
      eligibleDuplicateGroups(),
      prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id"::text AS "id" FROM "VideoFile" WHERE "curationStatus" = 'delete' AND "isPresent"
        UNION
        SELECT "videoFileId"::text FROM "VideoFileCategory" WHERE "categoryKey" = 'delete'
      `),
      prisma.transferJob.count({ where: { items: { some: { state: { in: unfinishedStates } } } } })
    ]);

    return {
      diskCount,
      fileCount: totals[0].files,
      totalBytes: totals[0].bytes,
      duplicateGroupCount: groups.length,
      pendingDuplicateGroupCount: countPendingDuplicateGroups(groups, new Set(markedForDeletion.map((file) => file.id))),
      activeTransferJobs
    };
  });

  app.get("/api/companion/status", { preHandler: requireWebAuth }, async () => {
    const presence = await companionPresence();

    return {
      online: presence.online,
      lastSeenAt: presence.lastSeenAt > 0 ? new Date(presence.lastSeenAt).toISOString() : null,
      staleAfterMs: presence.staleAfterMs,
      version: presence.version,
      mountedDiskCount: presence.mountedDiskCount,
      mountedDiskIds: presence.mountedDiskIds,
      agents: presence.agents
    };
  });
}
