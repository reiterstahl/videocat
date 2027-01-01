import type { CompanionConfig, ConfigKey } from "./config-store.js";

// The settings are saved as they change, so most of them apply to the running agent: it reads its
// environment each time it needs one. A few are only read when it starts; for those it restarts,
// but not in the middle of a scan, a copy or a playback: it waits until it has nothing to do, or
// until the user asks for it.

const restartKeys = new Set<ConfigKey>([
  "SERVER_URL", "COMPANION_PORT", "AGENT_STATE_DIR", "FFMPEG_PATH", "FFPROBE_PATH", "COMPANION_REMOTE_REMUX_ENABLED"
]);
const idleCheckMs = 2_000;

// now: in use already. restart: the agent restarts with them. later: it will, once it is free.
export type SettingsEffect = "now" | "restart" | "later";

export type SettingsApplyDeps = {
  busy: () => boolean;
  // The drive or folder being scanned was paused or removed: the scan must stop, not finish.
  scanDropped: () => boolean;
  // Timers that follow a setting take their new period.
  applied: () => void;
  restart: () => void;
};

export class SettingsApplier {
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: SettingsApplyDeps, private readonly env: NodeJS.ProcessEnv = process.env, private readonly checkMs = idleCheckMs) {}

  apply(config: CompanionConfig, changed: readonly ConfigKey[]): SettingsEffect {
    for (const key of changed) {
      if (!restartKeys.has(key)) this.env[key] = config[key];
    }
    if (changed.includes("COMPANION_LANGUAGE")) {
      const chosen = config.COMPANION_LANGUAGE;
      this.env.VIDEOCAT_LANGUAGE = chosen === "es" || chosen === "en" ? chosen : this.env.VIDEOCAT_SYSTEM_LANGUAGE ?? chosen;
    }
    this.deps.applied();
    if (this.deps.scanDropped()) return "restart";
    if (!changed.some((key) => restartKeys.has(key))) return "now";
    if (!this.deps.busy()) return "restart";
    this.wait();
    return "later";
  }

  get pending(): boolean {
    return this.timer !== null;
  }

  // Asked by the user: now, even if something is running.
  restartNow(): void {
    this.stop();
    this.deps.restart();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private wait(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (!this.deps.busy()) this.restartNow();
    }, this.checkMs);
    this.timer.unref?.();
  }
}

// Repeated work whose period is a setting: reschedule() takes the new one without a restart.
export class SettingTimers {
  private readonly timers: Array<{ period: () => number; run: () => void; current: number; handle: NodeJS.Timeout }> = [];

  every(period: () => number, run: () => void): void {
    const current = period();
    this.timers.push({ period, run, current, handle: setInterval(run, current) });
  }

  reschedule(): void {
    for (const timer of this.timers) {
      const next = timer.period();
      if (next === timer.current) continue;
      clearInterval(timer.handle);
      timer.current = next;
      timer.handle = setInterval(timer.run, next);
    }
  }

  stop(): void {
    for (const { handle } of this.timers) clearInterval(handle);
    this.timers.length = 0;
  }
}
