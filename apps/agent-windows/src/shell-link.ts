import crypto from "node:crypto";

// What only the tray can do (a folder dialog, the clipboard, the encrypted credential, updates,
// closing a window), asked by the agent on behalf of the windows it serves. The windows themselves
// get no bridge to the system. Whatever hosts the tray answers the same way: Electron today, Tauri
// later (COMPANION_TAURI_PLAN.es.md).
//
// The agent prints one line with the ask's id; the tray reads the ask through its API
// (GET /tray/asks/<id>, given once) and posts the answer to the same address. Nothing private
// travels on the output, which ends up in the activity log when a line is not recognised.

export const shellAskPrefix = "@@videocat-ask ";

export type PairingStatus = {
  paired: boolean;
  companionId: string | null;
  serverUrl: string | null;
  issuedAt: string | null;
  encryptionAvailable: boolean;
};

export type UpdateStatus = {
  installed: boolean;
  currentVersion: string;
  readyVersion: string | null;
  message?: string;
};

export type CompanionPage = "settings" | "activity";

export type ShellAsks = {
  "choose-folder": { payload: { title: string }; result: string | null };
  "copy-token": { payload: null; result: boolean };
  "pairing-status": { payload: null; result: PairingStatus };
  // Encrypted and kept by the tray; the shared token leaves the settings only after this.
  "store-credential": { payload: { companionId: string; serverUrl: string; issuedAt: string; credential: string }; result: null };
  // The agent wrote the settings: the tray reads them and restarts it.
  "settings-changed": { payload: { reason: "saved" | "paired" | "drives" }; result: null };
  // The agent wrote the settings and already follows them: the tray only reads them.
  "settings-applied": { payload: null; result: null };
  "drives-changed": { payload: null; result: null };
  "update-status": { payload: null; result: UpdateStatus };
  "check-updates": { payload: null; result: UpdateStatus };
  "install-update": { payload: null; result: null };
  "clear-activity": { payload: null; result: null };
  "close-window": { payload: { page: CompanionPage }; result: null };
};

export type ShellAskType = keyof ShellAsks;
export type ShellAsk = { [Type in ShellAskType]: { type: Type; payload: ShellAsks[Type]["payload"] } }[ShellAskType];

export function shellAskLine(id: string): string {
  return `${shellAskPrefix}${JSON.stringify({ id })}`;
}

export function parseShellAskLine(line: string): string | null {
  if (!line.startsWith(shellAskPrefix)) return null;
  try {
    const { id } = JSON.parse(line.slice(shellAskPrefix.length)) as { id?: unknown };
    return typeof id === "string" && /^[0-9a-f-]{36}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

type Pending = { ask: ShellAsk | null; resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };

export class ShellLink {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly print: (line: string) => void, private readonly noAnswer: () => string) {}

  ask<Type extends ShellAskType>(type: Type, payload: ShellAsks[Type]["payload"], timeoutMs = 30_000): Promise<ShellAsks[Type]["result"]> {
    const id = crypto.randomUUID();
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(this.noAnswer()));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { ask: { type, payload } as ShellAsk, resolve, reject, timer });
      this.print(shellAskLine(id));
    }) as Promise<ShellAsks[Type]["result"]>;
  }

  // Given once: a credential in an ask cannot be read again.
  take(id: string): ShellAsk | null {
    const pending = this.pending.get(id);
    const ask = pending?.ask ?? null;
    if (pending) pending.ask = null;
    return ask;
  }

  answer(id: string, answer: { ok: boolean; value?: unknown; message?: string }): boolean {
    const pending = this.pending.get(id);
    if (!pending) return false;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (answer.ok) pending.resolve(answer.value ?? null);
    else pending.reject(new Error(answer.message || this.noAnswer()));
    return true;
  }
}
