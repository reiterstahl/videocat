// Administración → Capturas: what a new frame width would take, from the server's per-disk figures
// (routes/thumbnail-size.ts), and how loud the warning should be.

export type ThumbnailDiskUsage = {
  id: string;
  name: string;
  kind: string;
  override: number | null;
  width: number;
  frames: number;
  measuredFrames: number;
  bytes: number;
  videos: number;
  videosAtWidth: number;
  estimates: Record<string, number>;
};

export type ThumbnailSizeResponse = {
  widths: number[];
  general: number;
  volume: { freeBytes: number; totalBytes: number } | null;
  companionVersion: number;
  outdatedCompanions: Array<{ name: string | null; version: number; lastSeenAt: string }>;
  disks: ThumbnailDiskUsage[];
};

// "fits": it grows, with room to spare. "large": it would take more than half of the free space.
// "exceeds": it would not fit (beyond 90 % of the free space), saving asks for a confirmation.
// "even": the frames are made again but take about the same (within 1 %).
export type EstimateLevel = "same" | "even" | "saves" | "fits" | "large" | "exceeds" | "unknown";

export type ThumbnailEstimate = {
  level: EstimateLevel;
  currentBytes: number;
  nextBytes: number;
  deltaBytes: number;
  // Videos whose frames would be made again (the ones already at the new width are not).
  videosToRedo: number;
  // Some frames are still being measured: the figures are extrapolated.
  partial: boolean;
};

// Common names under the widths, for the ones that match a usual video size.
export const widthNames: Record<number, string> = { 1280: "720p", 1920: "1080p", 3840: "2160p · 4K" };

// [disks] are the ones the change would touch, each going from its width to [width].
export function estimateWidthChange(disks: ThumbnailDiskUsage[], width: number, freeBytes: number | null): ThumbnailEstimate {
  const touched = disks.filter((disk) => disk.width !== width);
  const currentBytes = touched.reduce((sum, disk) => sum + disk.bytes, 0);
  // A disk with frames needs some measured bytes (all of them missing on the server gives none).
  const measurable = touched.every((disk) => disk.frames === 0 || (disk.measuredFrames > 0 && disk.bytes > 0));
  const nextBytes = touched.reduce((sum, disk) => sum + (disk.estimates[String(width)] ?? disk.bytes), 0);
  const deltaBytes = nextBytes - currentBytes;
  const videosToRedo = touched.reduce((sum, disk) => sum + disk.videos, 0);
  const partial = touched.some((disk) => disk.measuredFrames < disk.frames);

  let level: EstimateLevel;
  if (touched.length === 0 || videosToRedo === 0) level = "same";
  else if (!measurable) level = "unknown";
  else if (Math.abs(deltaBytes) <= Math.max(1, currentBytes * 0.01)) level = "even";
  else if (deltaBytes < 0) level = "saves";
  else if (freeBytes === null) level = "unknown";
  else if (deltaBytes > freeBytes * 0.9) level = "exceeds";
  else if (deltaBytes > freeBytes * 0.5) level = "large";
  else level = "fits";

  return { level, currentBytes, nextBytes, deltaBytes, videosToRedo, partial };
}

// Disks that follow the general width: the ones a change of the general width touches.
export function disksFollowingGeneral(disks: ThumbnailDiskUsage[]): ThumbnailDiskUsage[] {
  return disks.filter((disk) => disk.override === null);
}

