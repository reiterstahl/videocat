// How recently a drive was used (Administración): connected to a Companion or scanned. A drive
// left in a drawer for months can fail without anyone noticing; past a number of days VideoCAT
// recommends connecting it again. Both limits are set in Administración, in days.

export type DiskFreshnessLimits = { recentDays: number; staleDays: number };

export const defaultDiskFreshness: DiskFreshnessLimits = { recentDays: 30, staleDays: 60 };
export const diskFreshnessMaxDays = 3650;

// recent: seen within recentDays (green chip). stale: not seen for staleDays or more (red chip,
// "connect it again"). idle: in between, no chip. unknown: never seen (an S3 bucket, or no date).
export type DiskFreshnessState = "recent" | "idle" | "stale" | "unknown";

export type DiskFreshness = { state: DiskFreshnessState; lastActivityAt: Date | null; days: number | null };

const dayMs = 24 * 60 * 60 * 1000;

export function isValidDiskFreshness(limits: DiskFreshnessLimits): boolean {
  const { recentDays, staleDays } = limits;
  return Number.isInteger(recentDays) && Number.isInteger(staleDays)
    && recentDays >= 1 && staleDays <= diskFreshnessMaxDays && staleDays >= recentDays;
}

export function diskFreshness(
  disk: { lastScannedAt?: string | Date | null; lastSeenAt?: string | Date | null },
  options: { connected: boolean; limits: DiskFreshnessLimits; now?: number }
): DiskFreshness {
  const now = options.now ?? Date.now();
  const dates = [disk.lastScannedAt, disk.lastSeenAt]
    .map((value) => (value ? new Date(value) : null))
    .filter((value): value is Date => value !== null && Number.isFinite(value.getTime()));
  const latest = options.connected ? new Date(now) : dates.sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  if (!latest) return { state: "unknown", lastActivityAt: null, days: null };
  const days = Math.max(0, Math.floor((now - latest.getTime()) / dayMs));
  const { recentDays, staleDays } = options.limits;
  const state: DiskFreshnessState = days < recentDays ? "recent" : days >= staleDays ? "stale" : "idle";
  return { state, lastActivityAt: latest, days };
}
