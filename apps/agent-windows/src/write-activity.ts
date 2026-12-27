// While files are being copied to a drive, scanning it competes with the copy and reads files that
// are not finished. Two checks keep the scan out of the way:
//   - a file touched in the last few minutes is read twice, a moment apart: if it grew or its time
//     moved, it is still being written and waits for the next check of the drive;
//   - the drive's free space is sampled a moment apart: when it drops fast (something is writing a
//     lot), the scan still catalogues the videos but leaves their frames and fingerprints for later
//     (the server asks for them again on the next scan).

export type FileStamp = { size: number; mtimeMs: number; birthtimeMs: number };

// Files created or modified this recently get the second look.
export const recentlyTouchedMs = 5 * 60_000;
// The time between the two looks at a file and between the two free-space samples.
export const settleMs = 1_500;
// Writing faster than this (MB/s, COMPANION_BUSY_WRITE_MBPS) counts as a drive busy receiving data.
export const defaultBusyWriteMbps = 8;
// A busy drive is measured again after this long, not before every file.
export const busyCheckIntervalMs = 20_000;

export function recentlyTouched(stamp: FileStamp, nowMs: number, windowMs = recentlyTouchedMs): boolean {
  return nowMs - Math.max(stamp.mtimeMs, stamp.birthtimeMs) < windowMs;
}

export function stillChanging(before: FileStamp, after: FileStamp): boolean {
  return before.size !== after.size || before.mtimeMs !== after.mtimeMs;
}

// The first look at the files touched recently, taken while the scan counts them: by the time each
// one is read, enough time has usually passed and nobody waits.
export class FirstLooks {
  private readonly looks = new Map<string, { stamp: FileStamp; atMs: number }>();

  note(key: string, stamp: FileStamp, nowMs: number): void {
    if (recentlyTouched(stamp, nowMs)) this.looks.set(key, { stamp, atMs: nowMs });
  }

  // What to compare the second look with, and how long is left until it may be taken. A file that
  // was not there while counting, or changed since, takes its first look now.
  firstLook(key: string, current: FileStamp, nowMs: number): { stamp: FileStamp; waitMs: number } {
    const look = this.looks.get(key);
    if (!look || stillChanging(look.stamp, current)) return { stamp: current, waitMs: settleMs };
    return { stamp: look.stamp, waitMs: Math.max(0, settleMs - (nowMs - look.atMs)) };
  }
}

// Bytes per second written, from two free-space samples (freeing space counts as nothing).
export function writeRate(freeBefore: number, freeAfter: number, elapsedMs: number): number {
  if (elapsedMs <= 0) return 0;
  return Math.max(0, freeBefore - freeAfter) / (elapsedMs / 1000);
}

export function busyWriteBytesPerSecond(configured: string | undefined): number {
  const value = Number(configured);
  const mbps = Number.isFinite(value) && value > 0 ? value : defaultBusyWriteMbps;
  return mbps * 1024 * 1024;
}

type Sleep = (ms: number) => Promise<void>;
const sleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Whether a drive is busy receiving data, measured at most every busyCheckIntervalMs.
export class DriveWriteMonitor {
  private checkedAt = Number.NEGATIVE_INFINITY;
  private busy = false;
  rateBytesPerSecond = 0;

  constructor(
    private readonly freeBytes: () => Promise<number | null>,
    private readonly thresholdBytesPerSecond: number,
    private readonly now: () => number = Date.now,
    private readonly wait: Sleep = sleep
  ) {}

  async isBusy(): Promise<boolean> {
    if (this.now() - this.checkedAt < busyCheckIntervalMs) return this.busy;
    const before = await this.freeBytes();
    const started = this.now();
    await this.wait(settleMs);
    const after = await this.freeBytes();
    this.checkedAt = this.now();
    if (before == null || after == null) {
      this.busy = false;
      this.rateBytesPerSecond = 0;
      return false;
    }
    this.rateBytesPerSecond = writeRate(before, after, Math.max(1, this.checkedAt - started));
    this.busy = this.rateBytesPerSecond >= this.thresholdBytesPerSecond;
    return this.busy;
  }
}
