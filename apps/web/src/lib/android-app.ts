// The VideoCAT Android app opens this same page, from the person's own server, in a WebView and
// does natively what a WebView cannot. It announces itself with a JavaScript bridge
// (ANDROID_APP_PLAN.es.md):
//   window.VideoCatAndroid.version(): number       the bridge's version
//   window.VideoCatAndroid.capabilities(): string  a JSON list of what the app does natively
//   window.VideoCatAndroid.play(json) / stop()     with "play": the native player (version 2)
//   window.VideoCatAndroid.signedIn() / signedOut() with "device-login": the fingerprint signs in (version 4)
//   window.VideoCatAndroid.displayMode() / setDisplayMode(on, level) with "display-mode": fixed brightness (version 5)
// Without the bridge the page is in a browser and does everything itself.

type AndroidBridge = {
  version: () => number;
  capabilities: () => string;
  // Version 2, with "play": the native player.
  play?: (request: string) => void;
  stop?: () => void;
  // Version 3, with "settings": the app's own settings screen.
  openSettings?: () => void;
  // Version 4, with "device-login": the page is signed in, or Salir was used.
  signedIn?: () => void;
  signedOut?: () => void;
  // Version 5, with "display-mode": the screen at a fixed brightness while the app is in front.
  displayMode?: () => string;
  setDisplayMode?: (enabled: boolean, level: number) => void;
  // Version 6, with "protected-unlock": the fingerprint opens the protected folders.
  unlockProtected?: () => void;
};

export type AndroidApp = {
  version: number;
  capabilities: ReadonlySet<string>;
};

export function readAndroidApp(scope: { VideoCatAndroid?: unknown } = window as never): AndroidApp | null {
  const bridge = scope.VideoCatAndroid as Partial<AndroidBridge> | undefined;
  if (!bridge || typeof bridge.version !== "function") return null;
  try {
    const version = Number(bridge.version());
    if (!Number.isInteger(version) || version < 1) return null;
    let capabilities: unknown = [];
    try {
      capabilities = typeof bridge.capabilities === "function" ? JSON.parse(bridge.capabilities()) : [];
    } catch {
      capabilities = [];
    }
    const list = Array.isArray(capabilities) ? capabilities.filter((item): item is string => typeof item === "string") : [];
    return { version, capabilities: new Set(list) };
  } catch {
    return null;
  }
}

let cached: AndroidApp | null | undefined;

// The bridge exists before the page's first script runs and does not change while it is open.
export function androidApp(): AndroidApp | null {
  if (cached === undefined) cached = typeof window === "undefined" ? null : readAndroidApp();
  return cached;
}

// Chromecast from the page needs Chrome's Cast SDK, which a WebView lacks: inside the app it is
// offered only once the app casts natively.
export function canCastHere(): boolean {
  const app = androidApp();
  return !app || app.capabilities.has("cast");
}

// What closes with Escape: dialogs, sheets and menus (role="dialog") and the detail panel.
const topLayerSelector = '[role="dialog"], aside.vc-detail';

// Android's Back button. The app calls window.videocatAndroidBack() first: true means the page
// closed what was open on top, so Back stays on this section; false, and the app goes back a
// section (history) or leaves. Everything on top already closes with Escape, so Back presses it.
export function closeTopLayer(doc: Pick<Document, "querySelector"> = document, target: Pick<Window, "dispatchEvent"> = window): boolean {
  if (!doc.querySelector(topLayerSelector)) return false;
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  return true;
}

export function startAndroidBackHandling(scope: { videocatAndroidBack?: () => boolean } = window as never): void {
  if (!androidApp()) return;
  scope.videocatAndroidBack = () => closeTopLayer();
}

// What the page hands the native player: a stream session it opened, and what the controls need.
export type NativePlaybackRequest = {
  url: string;
  title: string;
  subtitle: string;
  // Seconds from the start.
  position: number;
  shuffle: boolean;
  canNext: boolean;
  canRandom: boolean;
  // A video played before this one in the same player session, for «Anterior» (app 1.3.0 on;
  // older apps ignore it and their Previous goes back to the start).
  canPrevious: boolean;
};

// What the native player reports back through window.videocatAndroidPlayer(event).
export type NativePlayerEvent =
  | { type: "next" }
  // «Anterior» within the first seconds: the video played before this one.
  | { type: "previous" }
  | { type: "ended" }
  | { type: "shuffle"; enabled: boolean }
  | { type: "closed"; position: number }
  // format: the phone could not read or decode the file (the temporary MP4 may help).
  | { type: "error"; position: number; format: boolean };

export type NativePlayer = {
  play: (request: NativePlaybackRequest) => void;
  stop: () => void;
};

let cachedPlayer: NativePlayer | null | undefined;

// The app's native player, when the app announces "play"; null in a browser or an older app.
export function nativePlayer(scope?: { VideoCatAndroid?: unknown }): NativePlayer | null {
  const page = scope === undefined;
  if (page && cachedPlayer !== undefined) return cachedPlayer;
  if (page && typeof window === "undefined") return null;
  scope ??= window as never;
  const app = page ? androidApp() : readAndroidApp(scope);
  const bridge = scope.VideoCatAndroid as Partial<AndroidBridge> | undefined;
  const player = app?.capabilities.has("play") && typeof bridge?.play === "function"
    ? {
        play: (request: NativePlaybackRequest) => bridge.play!(JSON.stringify(request)),
        stop: () => {
          try {
            bridge.stop?.();
          } catch {
            // The app went away; nothing left to stop.
          }
        }
      }
    : null;
  if (page) cachedPlayer = player;
  return player;
}

function seconds(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

export function readNativePlayerEvent(raw: unknown): NativePlayerEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const event = raw as Record<string, unknown>;
  switch (event.type) {
    case "next":
    case "previous":
    case "ended":
      return { type: event.type };
    case "shuffle":
      return typeof event.enabled === "boolean" ? { type: "shuffle", enabled: event.enabled } : null;
    case "closed":
      return { type: "closed", position: seconds(event.position) };
    case "error":
      return { type: "error", position: seconds(event.position), format: event.format === true };
    default:
      return null;
  }
}

// Receives the native player's events while the returned function has not been called.
export function listenToNativePlayer(
  handler: (event: NativePlayerEvent) => void,
  scope: { videocatAndroidPlayer?: (event: unknown) => void } = window as never
): () => void {
  const listener = (raw: unknown) => {
    const event = readNativePlayerEvent(raw);
    if (event) handler(event);
  };
  scope.videocatAndroidPlayer = listener;
  return () => {
    if (scope.videocatAndroidPlayer === listener) delete scope.videocatAndroidPlayer;
  };
}

// Opens the Android app's own settings (fingerprint lock, server) when the app announces them.
export function androidAppSettings(scope?: { VideoCatAndroid?: unknown }): (() => void) | null {
  if (scope === undefined && typeof window === "undefined") return null;
  const target = scope ?? (window as never as { VideoCatAndroid?: unknown });
  const app = scope === undefined ? androidApp() : readAndroidApp(target);
  const bridge = target.VideoCatAndroid as Partial<AndroidBridge> | undefined;
  if (!app?.capabilities.has("settings") || typeof bridge?.openSettings !== "function") return null;
  return () => {
    try {
      bridge.openSettings!();
    } catch {
      // The app went away.
    }
  };
}

export type AndroidDeviceLogin = {
  signedIn: () => void;
  signedOut: () => void;
};

// The app's fingerprint sign-in (version 4, "device-login"): once the page is signed in, with the
// app's lock on, the fingerprint signs in from then on without the password; Salir ends it.
export function androidDeviceLogin(scope?: { VideoCatAndroid?: unknown }): AndroidDeviceLogin | null {
  if (scope === undefined && typeof window === "undefined") return null;
  const target = scope ?? (window as never as { VideoCatAndroid?: unknown });
  const app = scope === undefined ? androidApp() : readAndroidApp(target);
  const bridge = target.VideoCatAndroid as Partial<AndroidBridge> | undefined;
  if (!app?.capabilities.has("device-login") || typeof bridge?.signedIn !== "function" || typeof bridge.signedOut !== "function") return null;
  const call = (method: () => void) => () => {
    try {
      method.call(bridge);
    } catch {
      // The app went away.
    }
  };
  return { signedIn: call(bridge.signedIn), signedOut: call(bridge.signedOut) };
}

// The fingerprint opened a new session while the page was open (the app calls
// window.videocatAndroidSessionRefreshed()): the page checks its session again.
export function listenToAndroidSessionRefresh(
  handler: () => void,
  scope: { videocatAndroidSessionRefreshed?: () => void } = window as never
): () => void {
  scope.videocatAndroidSessionRefreshed = handler;
  return () => {
    if (scope.videocatAndroidSessionRefreshed === handler) delete scope.videocatAndroidSessionRefreshed;
  };
}

export type DisplayModeState = { enabled: boolean; level: number };

export type AndroidDisplayMode = {
  read: () => DisplayModeState;
  set: (state: DisplayModeState) => void;
};

export const displayModeMinLevel = 0.05;

export function readDisplayModeState(raw: string): DisplayModeState {
  try {
    const value = JSON.parse(raw) as { enabled?: unknown; level?: unknown };
    const level = typeof value.level === "number" && Number.isFinite(value.level) ? Math.min(1, Math.max(displayModeMinLevel, value.level)) : 0.8;
    return { enabled: value.enabled === true, level };
  } catch {
    return { enabled: false, level: 0.8 };
  }
}

// "Modo visualización" (version 5, "display-mode"): the app keeps the screen at a chosen
// brightness while it is in front, and remembers the level.
export function androidDisplayMode(scope?: { VideoCatAndroid?: unknown }): AndroidDisplayMode | null {
  if (scope === undefined && typeof window === "undefined") return null;
  const target = scope ?? (window as never as { VideoCatAndroid?: unknown });
  const app = scope === undefined ? androidApp() : readAndroidApp(target);
  const bridge = target.VideoCatAndroid as Partial<AndroidBridge> | undefined;
  if (!app?.capabilities.has("display-mode") || typeof bridge?.displayMode !== "function" || typeof bridge.setDisplayMode !== "function") return null;
  return {
    read: () => {
      try {
        return readDisplayModeState(bridge.displayMode!.call(bridge));
      } catch {
        return { enabled: false, level: 0.8 };
      }
    },
    set: ({ enabled, level }) => {
      try {
        bridge.setDisplayMode!.call(bridge, enabled, Math.min(1, Math.max(displayModeMinLevel, level)));
      } catch {
        // The app went away.
      }
    }
  };
}

// What the app answers to unlockProtected(): "unlocked" (the session has the protected folders
// now), "needs-pin" (this phone was never given them: their PIN has to be typed once here),
// "cancelled" (the person closed the prompt) or "unavailable" (no fingerprint sign-in on this phone).
export type ProtectedUnlockResult = "unlocked" | "needs-pin" | "cancelled" | "unavailable";

const protectedUnlockResults = new Set<ProtectedUnlockResult>(["unlocked", "needs-pin", "cancelled", "unavailable"]);

// The fingerprint before the PIN, inside an app that announces "protected-unlock".
export function androidProtectedUnlock(
  scope?: { VideoCatAndroid?: unknown; videocatAndroidProtectedUnlock?: (answer: unknown) => void },
  timeoutMs = 120_000
): (() => Promise<ProtectedUnlockResult>) | null {
  if (scope === undefined && typeof window === "undefined") return null;
  const target = scope ?? (window as never as { VideoCatAndroid?: unknown; videocatAndroidProtectedUnlock?: (answer: unknown) => void });
  const app = scope === undefined ? androidApp() : readAndroidApp(target);
  const bridge = target.VideoCatAndroid as Partial<AndroidBridge> | undefined;
  if (!app?.capabilities.has("protected-unlock") || typeof bridge?.unlockProtected !== "function") return null;
  return () => new Promise<ProtectedUnlockResult>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: ProtectedUnlockResult) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (target.videocatAndroidProtectedUnlock === listener) delete target.videocatAndroidProtectedUnlock;
      resolve(result);
    };
    const listener = (answer: unknown) => {
      const result = (answer as { result?: unknown } | null)?.result;
      finish(protectedUnlockResults.has(result as ProtectedUnlockResult) ? result as ProtectedUnlockResult : "unavailable");
    };
    target.videocatAndroidProtectedUnlock = listener;
    // An app that never answers (it went away) leaves the PIN as the way in.
    timer = setTimeout(() => finish("unavailable"), timeoutMs);
    try {
      bridge.unlockProtected!.call(bridge);
    } catch {
      finish("unavailable");
    }
  });
}
