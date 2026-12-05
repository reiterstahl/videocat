import fs from "node:fs/promises";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { defaultThumbnailWidth, isThumbnailWidth, thumbnailWidths, type ThumbnailWidth } from "@videocat/shared";
import { env } from "./env.js";
import { prisma } from "./prisma.js";
import { jpegDimensions } from "./jpeg-dimensions.js";

export { jpegDimensions };

// The width frames are stored at (Administración → Capturas): a general one and, per disk, an
// optional other one. Each frame keeps the width it was made with (Thumbnail.targetWidth); when it
// differs, the next scan of its disk makes it again. Nothing is removed beforehand: the old frame
// stays until the new one replaces it.

export const thumbnailWidthKey = "thumbnail_width";
// Companions from this version on make frames at the asked width (older ones always make 640).
export const thumbnailWidthCompanionVersion = 27;

export async function generalThumbnailWidth(): Promise<ThumbnailWidth> {
  const row = await prisma.appSetting.findUnique({ where: { key: thumbnailWidthKey }, select: { value: true } });
  const value = Number(row?.value);
  return isThumbnailWidth(value) ? value : defaultThumbnailWidth;
}

export async function setGeneralThumbnailWidth(width: ThumbnailWidth): Promise<void> {
  await prisma.appSetting.upsert({
    where: { key: thumbnailWidthKey },
    create: { key: thumbnailWidthKey, value: String(width) },
    update: { value: String(width) }
  });
}

export function effectiveThumbnailWidth(diskWidth: number | null | undefined, general: ThumbnailWidth): ThumbnailWidth {
  return isThumbnailWidth(diskWidth) ? diskWidth : general;
}

export async function diskThumbnailWidth(diskId: string): Promise<ThumbnailWidth> {
  const [disk, general] = await Promise.all([
    prisma.disk.findUnique({ where: { id: diskId }, select: { thumbnailWidth: true } }),
    generalThumbnailWidth()
  ]);
  return effectiveThumbnailWidth(disk?.thumbnailWidth, general);
}

// ---------------------------------------------------------------------------------------------
// Background measurement of the frames stored before the sizes were recorded.

const measureBatch = 200;
let measuring: Promise<void> | null = null;

async function measureFile(relativePath: string): Promise<{ width: number | null; height: number | null; sizeBytes: number }> {
  const base = path.resolve(env.THUMBNAILS_DIR);
  const file = path.resolve(base, ...relativePath.split("/"));
  if (!file.startsWith(`${base}${path.sep}`)) return { width: null, height: null, sizeBytes: 0 };
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(file, "r");
    const { size } = await handle.stat();
    const head = Buffer.alloc(Math.min(size, 64 * 1024));
    await handle.read(head, 0, head.length, 0);
    const dimensions = jpegDimensions(head);
    return { width: dimensions?.width ?? null, height: dimensions?.height ?? null, sizeBytes: size };
  } catch {
    // Missing: the repair queue asks for it again; it counts as measured, with no size.
    return { width: null, height: null, sizeBytes: 0 };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

// Measures every frame without a size, a batch at a time, without holding up anything else.
// Returns at once; a second call while one runs joins it.
export function measureStoredThumbnails(log: { info: (message: string) => void; warn: (message: string) => void }): Promise<void> {
  if (measuring) return measuring;
  measuring = (async () => {
    let measured = 0;
    try {
      for (;;) {
        const rows = await prisma.thumbnail.findMany({
          where: { sizeBytes: null },
          select: { id: true, relativePath: true },
          take: measureBatch
        });
        if (rows.length === 0) break;
        for (const row of rows) {
          const size = await measureFile(row.relativePath);
          // Only if still unmeasured: an upload meanwhile already wrote the new frame's size.
          await prisma.thumbnail.updateMany({ where: { id: row.id, sizeBytes: null }, data: size });
        }
        measured += rows.length;
        // Leave room for requests between batches.
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      if (measured > 0) log.info(`Measured ${measured} stored frame(s) for Capturas.`);
    } catch (error) {
      log.warn(`Could not finish measuring the stored frames: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      measuring = null;
    }
  })();
  return measuring;
}

// ---------------------------------------------------------------------------------------------
// What Administración → Capturas shows.

export type DiskThumbnailUsage = {
  diskId: string;
  frames: number;
  measuredFrames: number;
  bytes: number;
  videos: number;
  // Videos whose 15 frames are all at the disk's width.
  videosAtWidth: number;
  // Estimated bytes of this disk's frames at each width.
  estimates: Record<string, number>;
};

type UsageRow = {
  diskId: string;
  frames: bigint;
  measuredFrames: bigint;
  bytes: bigint | null;
  videos: bigint;
  videosAtWidth: bigint;
};

type EstimateRow = { diskId: string; width: number; bytes: number | null };

export async function thumbnailUsage(general: ThumbnailWidth): Promise<DiskThumbnailUsage[]> {
  const usage = await prisma.$queryRaw<UsageRow[]>(Prisma.sql`
    SELECT
      vf."diskId" AS "diskId",
      COUNT(t."id") AS "frames",
      COUNT(t."sizeBytes") AS "measuredFrames",
      SUM(t."sizeBytes") AS "bytes",
      COUNT(DISTINCT vf."id") AS "videos",
      COUNT(DISTINCT vf."id") - COUNT(DISTINCT vf."id") FILTER (
        WHERE t."targetWidth" <> COALESCE(d."thumbnailWidth", ${general})
      ) AS "videosAtWidth"
    FROM "Thumbnail" t
    JOIN "VideoFile" vf ON vf."id" = t."videoFileId"
    JOIN "Disk" d ON d."id" = vf."diskId"
    WHERE vf."isPresent" = true
    GROUP BY vf."diskId"
  `);

  // For each measured frame: the video's width as the frame sees it. A frame narrower than the
  // width it was made with comes from a narrower video (frames are never enlarged); otherwise the
  // video's own size, its short side for a portrait frame.
  const widths = Prisma.join(thumbnailWidths.map((width) => Prisma.sql`(${width}::int)`));
  const estimates = await prisma.$queryRaw<EstimateRow[]>(Prisma.sql`
    WITH frames AS (
      SELECT
        vf."diskId" AS "diskId",
        t."sizeBytes"::float8 AS bytes,
        t."width"::float8 AS width,
        CASE
          WHEN t."width" < t."targetWidth" - 2 THEN t."width"
          WHEN t."height" > t."width" THEN LEAST(vf."width", vf."height")
          ELSE GREATEST(vf."width", vf."height")
        END::float8 AS source
      FROM "Thumbnail" t
      JOIN "VideoFile" vf ON vf."id" = t."videoFileId"
      WHERE vf."isPresent" = true AND t."sizeBytes" > 0 AND t."width" > 0
    )
    SELECT f."diskId" AS "diskId", w.width AS "width",
      SUM(f.bytes * POWER(LEAST(w.width, COALESCE(f.source, w.width)) / f.width, 2)) AS "bytes"
    FROM frames f CROSS JOIN (VALUES ${widths}) AS w(width)
    GROUP BY f."diskId", w.width
  `);

  return usage.map((row) => {
    const frames = Number(row.frames);
    const measuredFrames = Number(row.measuredFrames);
    // Frames not measured yet count like the measured ones of the same disk.
    const scale = measuredFrames > 0 ? frames / measuredFrames : 0;
    const byWidth: Record<string, number> = {};
    for (const width of thumbnailWidths) {
      const estimate = estimates.find((item) => item.diskId === row.diskId && item.width === width);
      byWidth[String(width)] = Math.round(Number(estimate?.bytes ?? 0) * scale);
    }
    return {
      diskId: row.diskId,
      frames,
      measuredFrames,
      bytes: Math.round(Number(row.bytes ?? 0n) * scale),
      videos: Number(row.videos),
      videosAtWidth: Number(row.videosAtWidth),
      estimates: byWidth
    };
  });
}

// Free and total space of the volume that holds the frames.
export async function thumbnailVolume(): Promise<{ freeBytes: number; totalBytes: number } | null> {
  try {
    const stats = await fs.statfs(env.THUMBNAILS_DIR);
    return { freeBytes: Number(stats.bavail) * Number(stats.bsize), totalBytes: Number(stats.blocks) * Number(stats.bsize) };
  } catch {
    return null;
  }
}
