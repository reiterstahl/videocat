import { defaultDiskFreshness, isValidDiskFreshness, type DiskFreshnessLimits } from "@videocat/shared";
import { prisma } from "./prisma.js";
import { disksByAgentIdentifiers } from "./disk-identifiers.js";

// Administración: a drive seen (connected or scanned) within recentDays shows a green chip; one
// not seen for staleDays or more, a red one recommending to connect it again.
export const diskFreshnessKey = "disk_freshness";

export async function diskFreshnessLimits(): Promise<DiskFreshnessLimits> {
  const row = await prisma.appSetting.findUnique({ where: { key: diskFreshnessKey }, select: { value: true } });
  try {
    const parsed = JSON.parse(row?.value ?? "null") as DiskFreshnessLimits | null;
    if (parsed && isValidDiskFreshness(parsed)) return { recentDays: parsed.recentDays, staleDays: parsed.staleDays };
  } catch {
    // A damaged value falls back to the defaults.
  }
  return defaultDiskFreshness;
}

export async function setDiskFreshnessLimits(limits: DiskFreshnessLimits): Promise<void> {
  const value = JSON.stringify({ recentDays: limits.recentDays, staleDays: limits.staleDays });
  await prisma.appSetting.upsert({ where: { key: diskFreshnessKey }, create: { key: diskFreshnessKey, value }, update: { value } });
}

// Heartbeats come every few seconds: the date is written when it is missing or older than this.
export const lastSeenWriteEveryMs = 10 * 60 * 1000;

export async function markDisksSeen(identifiers: readonly string[], now = new Date()): Promise<void> {
  if (identifiers.length === 0) return;
  await prisma.disk.updateMany({
    where: {
      AND: [
        disksByAgentIdentifiers([...identifiers]),
        { OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: new Date(now.getTime() - lastSeenWriteEveryMs) } }] }
      ]
    },
    data: { lastSeenAt: now }
  });
}
