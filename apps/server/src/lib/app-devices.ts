import crypto from "node:crypto";
import { constantTimeHashEqual, hashAgentSecret } from "./agent-credentials.js";
import { prisma } from "./prisma.js";

// The Android app's fingerprint lock signs in without the password for this long after the
// password was last typed on the phone; then it asks for the password once more.
export const deviceLoginDays = 60;
// Phones signed in at once; a new one past this replaces the one used least recently.
const maxDevices = 20;

export type AppDeviceSummary = {
  id: string;
  name: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date;
  protectedFolders: boolean;
};

export type DeviceSignIn =
  | { ok: true; expiresAt: Date; protectedFolders: boolean }
  | { ok: false; reason: "invalid" | "revoked" | "expired" };

// Revoked phones, so the sessions they opened stop working at once (checked on every request).
const revoked = new Set<string>();

export function isDeviceRevoked(deviceId: string): boolean {
  return revoked.has(deviceId);
}

export async function loadRevokedDevices(): Promise<void> {
  const rows = await prisma.appDevice.findMany({ where: { revokedAt: { not: null } }, select: { id: true } });
  for (const row of rows) revoked.add(row.id);
}

function summary(device: { id: string; name: string; createdAt: Date; lastUsedAt: Date | null; expiresAt: Date; protectedPinKey: string | null }, pinKey: string): AppDeviceSummary {
  return {
    id: device.id,
    name: device.name,
    createdAt: device.createdAt,
    lastUsedAt: device.lastUsedAt,
    expiresAt: device.expiresAt,
    protectedFolders: device.protectedPinKey !== null && device.protectedPinKey === pinKey
  };
}

/**
 * A phone signs in with the fingerprint from now on. The token is returned once and kept only
 * as a hash; [replaces] is the phone's previous registration, closed with this one.
 */
export async function enrollDevice(input: {
  name: string;
  replaces?: string;
  passwordKey: string;
  protectedPinKey: string | null;
  now?: Date;
}): Promise<{ id: string; token: string; expiresAt: Date; protectedFolders: boolean }> {
  const now = input.now ?? new Date();
  if (input.replaces) await revokeDevice(input.replaces, now);
  const active = await prisma.appDevice.findMany({
    where: { revokedAt: null, expiresAt: { gt: now } },
    orderBy: [{ lastUsedAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }],
    select: { id: true }
  });
  for (const old of active.slice(0, Math.max(0, active.length - maxDevices + 1))) await revokeDevice(old.id, now);

  const id = crypto.randomUUID();
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + deviceLoginDays * 24 * 60 * 60 * 1000);
  await prisma.appDevice.create({
    data: {
      id,
      name: input.name.trim().slice(0, 80) || "Android",
      tokenHash: hashAgentSecret(token),
      passwordKey: input.passwordKey,
      protectedPinKey: input.protectedPinKey,
      createdAt: now,
      expiresAt
    }
  });
  return { id, token, expiresAt, protectedFolders: input.protectedPinKey !== null };
}

/** The phone's fingerprint opened its token: whether it still signs in, and with protected folders. */
export async function signInDevice(input: { id: string; token: string; passwordKey: string; pinKey: string; now?: Date }): Promise<DeviceSignIn> {
  const now = input.now ?? new Date();
  const device = await prisma.appDevice.findUnique({ where: { id: input.id } });
  if (!device || !constantTimeHashEqual(hashAgentSecret(input.token), device.tokenHash)) return { ok: false, reason: "invalid" };
  if (device.revokedAt) return { ok: false, reason: "revoked" };
  // A new admin password signs every phone out, like every browser.
  if (device.expiresAt <= now || device.passwordKey !== input.passwordKey) return { ok: false, reason: "expired" };

  const protectedFolders = device.protectedPinKey !== null && device.protectedPinKey === input.pinKey;
  await prisma.appDevice.update({
    where: { id: device.id },
    data: { lastUsedAt: now, ...(device.protectedPinKey !== null && !protectedFolders ? { protectedPinKey: null } : {}) }
  });
  return { ok: true, expiresAt: device.expiresAt, protectedFolders };
}

/** The PIN was typed on this phone: its fingerprint opens the protected folders from now on. */
export async function grantProtectedFolders(deviceId: string, pinKey: string): Promise<void> {
  await prisma.appDevice.updateMany({ where: { id: deviceId, revokedAt: null }, data: { protectedPinKey: pinKey } });
}

export async function revokeDevice(deviceId: string, now = new Date()): Promise<boolean> {
  const result = await prisma.appDevice.updateMany({ where: { id: deviceId, revokedAt: null }, data: { revokedAt: now } });
  revoked.add(deviceId);
  return result.count > 0;
}

export async function listDevices(input: { passwordKey: string; pinKey: string; now?: Date }): Promise<AppDeviceSummary[]> {
  const now = input.now ?? new Date();
  const rows = await prisma.appDevice.findMany({
    where: { revokedAt: null, expiresAt: { gt: now }, passwordKey: input.passwordKey },
    orderBy: { createdAt: "desc" }
  });
  return rows.map((row) => summary(row, input.pinKey));
}
