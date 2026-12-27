import { Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";
import { currentProtectedPatterns } from "./protected-paths.js";

// Reading the whole catalogue at once: PostgreSQL writes the rows as one JSON text, several times
// faster to read than fifty thousand records built one by one.

export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

export function protectedPathSql(field: Prisma.Sql, protectedUnlocked: boolean): Prisma.Sql {
  if (protectedUnlocked || currentProtectedPatterns().length === 0) return Prisma.empty;
  return Prisma.sql`AND NOT (${Prisma.join(
    currentProtectedPatterns().map((pattern) => Prisma.sql`${field} ILIKE ${`%${escapeLikePattern(pattern)}%`} ESCAPE '\\'`),
    " OR "
  )})`;
}

export const hiddenRootFolders = new Set(["$recycle.bin", "system volume information"]);

// The same files as visibleFilesWhere in routes/catalog.ts, as SQL conditions (starting with AND).
export function visibleFilesSql(protectedUnlocked: boolean, diskIds: string[] = []): Prisma.Sql {
  return Prisma.sql`
    AND "isPresent"
    AND lower(split_part(ltrim(translate("relativePath", chr(92), '/'), '/'), '/', 1)) <> ALL(${[...hiddenRootFolders]}::text[])
    ${protectedPathSql(Prisma.sql`"relativePath"`, protectedUnlocked)}
    ${diskIds.length > 0 ? Prisma.sql`AND "diskId" = ANY(${diskIds}::uuid[])` : Prisma.empty}
  `;
}

async function readRows<Row>(columns: Prisma.Sql, protectedUnlocked: boolean, diskIds: string[]): Promise<Row[]> {
  const [row] = await prisma.$queryRaw<Array<{ rows: string | null }>>(Prisma.sql`
    SELECT json_agg(json_build_array(${columns}) ORDER BY "id")::text AS "rows"
    FROM "VideoFile"
    WHERE TRUE ${visibleFilesSql(protectedUnlocked, diskIds)}
  `);
  return row.rows ? JSON.parse(row.rows) as Row[] : [];
}

export type PlacedFile = { diskId: string; diskName: string; relativePath: string; sizeBytes: number; folderSizeBytes: number | null };

export async function placedFiles(protectedUnlocked: boolean, diskIds: string[] = []): Promise<PlacedFile[]> {
  const [disks, rows] = await Promise.all([
    prisma.disk.findMany({ select: { id: true, name: true } }),
    readRows<[string, string, number, number | null]>(Prisma.sql`"diskId", "relativePath", "sizeBytes", "folderSizeBytes"`, protectedUnlocked, diskIds)
  ]);
  const names = new Map(disks.map((disk) => [disk.id, disk.name]));
  return rows.map(([diskId, relativePath, sizeBytes, folderSizeBytes]) => ({ diskId, diskName: names.get(diskId) ?? "", relativePath, sizeBytes, folderSizeBytes }));
}

export type FacetFile = { id: string; filename: string; extension: string; relativePath: string; curationStatus: string };

export async function facetFiles(protectedUnlocked: boolean, diskIds: string[] = []): Promise<FacetFile[]> {
  const rows = await readRows<[string, string, string, string, string]>(Prisma.sql`"id", "filename", "extension", "relativePath", "curationStatus"`, protectedUnlocked, diskIds);
  return rows.map(([id, filename, extension, relativePath, curationStatus]) => ({ id, filename, extension, relativePath, curationStatus }));
}
