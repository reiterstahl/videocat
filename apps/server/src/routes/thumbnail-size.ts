import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { isThumbnailWidth, thumbnailWidths } from "@videocat/shared";
import { requireWebAuth } from "../lib/auth.js";
import { prisma } from "../lib/prisma.js";
import { recordAction } from "../lib/action-audit.js";
import {
  effectiveThumbnailWidth,
  generalThumbnailWidth,
  measureStoredThumbnails,
  setGeneralThumbnailWidth,
  thumbnailUsage,
  thumbnailVolume,
  thumbnailWidthCompanionVersion
} from "../lib/thumbnail-size.js";

const widthSchema = z.number().int().refine(isThumbnailWidth, "Unknown width");
// Companions seen in this window count when telling which ones still make 640 px frames.
const recentCompanionMs = 60 * 24 * 60 * 60 * 1000;

// Administración → Capturas: the width frames are stored at, in general and per disk, with what
// they take now and would take at each width.
export async function thumbnailSizeRoutes(app: FastifyInstance) {
  app.get("/api/admin/thumbnail-size", { preHandler: requireWebAuth }, async (request) => {
    const general = await generalThumbnailWidth();
    const [disks, usage, volume, companions] = await Promise.all([
      prisma.disk.findMany({ select: { id: true, name: true, kind: true, thumbnailWidth: true }, orderBy: { name: "asc" } }),
      thumbnailUsage(general),
      thumbnailVolume(),
      prisma.companionAgent.findMany({
        where: { lastSeenAt: { gte: new Date(Date.now() - recentCompanionMs) } },
        select: { name: true, version: true, lastSeenAt: true },
        orderBy: { lastSeenAt: "desc" }
      })
    ]);
    // Frames stored before their sizes were recorded are measured in the background.
    void measureStoredThumbnails(request.log);

    return {
      widths: thumbnailWidths,
      general,
      volume,
      companionVersion: thumbnailWidthCompanionVersion,
      outdatedCompanions: companions
        .filter((companion) => companion.version < thumbnailWidthCompanionVersion)
        .map((companion) => ({ name: companion.name, version: companion.version, lastSeenAt: companion.lastSeenAt.toISOString() })),
      disks: disks.map((disk) => {
        const stats = usage.find((item) => item.diskId === disk.id);
        return {
          id: disk.id,
          name: disk.name,
          kind: disk.kind,
          override: isThumbnailWidth(disk.thumbnailWidth) ? disk.thumbnailWidth : null,
          width: effectiveThumbnailWidth(disk.thumbnailWidth, general),
          frames: stats?.frames ?? 0,
          measuredFrames: stats?.measuredFrames ?? 0,
          bytes: stats?.bytes ?? 0,
          videos: stats?.videos ?? 0,
          videosAtWidth: stats?.videosAtWidth ?? 0,
          estimates: stats?.estimates ?? {}
        };
      })
    };
  });

  app.put("/api/admin/thumbnail-size", { preHandler: requireWebAuth }, async (request) => {
    const { width } = z.object({ width: widthSchema }).parse(request.body);
    const previous = await generalThumbnailWidth();
    await setGeneralThumbnailWidth(width);
    await recordAction({ action: "thumbnails.width", actorType: "web", actorId: "admin", target: String(width), result: { previous } });
    return { ok: true, general: width };
  });

  // null: the disk follows the general width again.
  app.put("/api/admin/disks/:id/thumbnail-width", { preHandler: requireWebAuth }, async (request, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const { width } = z.object({ width: widthSchema.nullable() }).parse(request.body);
    const disk = await prisma.disk.findUnique({ where: { id }, select: { thumbnailWidth: true } });
    if (!disk) return reply.code(404).send({ message: "Disk not found" });
    await prisma.disk.update({ where: { id }, data: { thumbnailWidth: width } });
    await recordAction({ action: "disk.thumbnail-width", actorType: "web", actorId: "admin", diskId: id, target: width === null ? "general" : String(width), result: { previous: disk.thumbnailWidth } });
    return { ok: true, override: width };
  });
}
