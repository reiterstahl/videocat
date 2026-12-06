import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { diskFreshnessMaxDays } from "@videocat/shared";
import { requireWebAuth } from "../lib/auth.js";
import { recordAction } from "../lib/action-audit.js";
import { diskFreshnessLimits, setDiskFreshnessLimits } from "../lib/disk-freshness.js";

const days = z.number().int().min(1).max(diskFreshnessMaxDays);

// Administración: after how many days a drive stops being up to date (green) and when it is time
// to connect it again (red).
export async function diskFreshnessRoutes(app: FastifyInstance) {
  app.get("/api/admin/disk-freshness", { preHandler: requireWebAuth }, async () => diskFreshnessLimits());

  app.put("/api/admin/disk-freshness", { preHandler: requireWebAuth }, async (request, reply) => {
    const limits = z.object({ recentDays: days, staleDays: days }).parse(request.body);
    if (limits.staleDays < limits.recentDays) {
      return reply.code(400).send({ message: "Los días para recomendar reconectar no pueden ser menos que los días de «al día»." });
    }
    const previous = await diskFreshnessLimits();
    await setDiskFreshnessLimits(limits);
    await recordAction({ action: "disks.freshness", actorType: "web", actorId: "admin", target: `${limits.recentDays}/${limits.staleDays}`, result: { previous } });
    return limits;
  });
}
