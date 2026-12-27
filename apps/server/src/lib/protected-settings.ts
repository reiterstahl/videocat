import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { accentColors, isAccentKey, remoteStreamBufferDefaultMb, remoteStreamBufferOptionsMb, type AccentKey } from "@videocat/shared";
import { env } from "./env.js";
import { constantTimeStringEqual, hashPin, verifyHashedPin } from "./pin-security.js";
import { prisma } from "./prisma.js";

const pinHashKey = "protected_folder_pin_hash";
const patternsKey = "protected_folder_patterns";
const chromecastEnabledKey = "profile_chromecast_enabled";
const remoteStreamBufferKey = "remote_stream_buffer_mb";
const accentKey = "profile_accent";

type SettingRow = {
  value: string;
};

let patternsCache: { value: string[]; expiresAt: number } | null = null;
let streamBufferCache: { value: number; expiresAt: number } | null = null;
let pinKeyCache: { value: string; expiresAt: number } | null = null;

function envPatterns(): string[] {
  return normalizeProtectedPatterns(env.PROTECTED_FOLDER_PATTERNS.split(","));
}

async function getSetting(key: string): Promise<string | null> {
  const rows = await prisma.$queryRaw<SettingRow[]>(Prisma.sql`
    SELECT "value"
    FROM "AppSetting"
    WHERE "key" = ${key}
    LIMIT 1
  `);
  return rows[0]?.value ?? null;
}

async function setSetting(key: string, value: string): Promise<void> {
  await prisma.$executeRaw(Prisma.sql`
    INSERT INTO "AppSetting" ("key", "value", "createdAt", "updatedAt")
    VALUES (${key}, ${value}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT ("key") DO UPDATE
    SET "value" = EXCLUDED."value",
        "updatedAt" = CURRENT_TIMESTAMP
  `);
}

export function normalizeProtectedPatterns(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const normalized = trimmed.toLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(trimmed.slice(0, 80));
  }
  return result.slice(0, 50);
}

export function relativePathMatchesProtectedPatterns(relativePath: string, patterns: string[]): boolean {
  if (patterns.length === 0) return false;
  return relativePath
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean)
    .some((segment) => {
      const normalized = segment.toLowerCase();
      return patterns.some((pattern) => normalized.includes(pattern.toLowerCase()));
    });
}

export function clearProtectedSettingsCache(): void {
  patternsCache = null;
  streamBufferCache = null;
  pinKeyCache = null;
}

export async function protectedFolderPatterns(): Promise<string[]> {
  if (patternsCache && patternsCache.expiresAt > Date.now()) return patternsCache.value;
  const stored = await getSetting(patternsKey);
  let value = envPatterns();
  if (stored) {
    try {
      const parsed = JSON.parse(stored);
      value = Array.isArray(parsed) ? normalizeProtectedPatterns(parsed) : value;
    } catch {
      value = envPatterns();
    }
  }
  patternsCache = { value, expiresAt: Date.now() + 10_000 };
  return value;
}

export async function isValidProtectedFolderPin(pin: string): Promise<boolean> {
  const storedHash = await getSetting(pinHashKey);
  if (storedHash) return verifyHashedPin(pin, storedHash);
  return constantTimeStringEqual(pin, env.PROTECTED_FOLDER_PIN);
}

// Stands for the current PIN without revealing it: it changes when the PIN does. An unlock (and a
// phone given the protected folders) carries it, and stops counting once the PIN changes.
// Read on every request that carries an unlock, so it is cached briefly; a PIN change clears it.
export async function protectedPinKey(): Promise<string> {
  if (pinKeyCache && pinKeyCache.expiresAt > Date.now()) return pinKeyCache.value;
  const storedHash = await getSetting(pinHashKey);
  const source = storedHash ? `hash\n${storedHash}` : `env\n${env.PROTECTED_FOLDER_PIN}`;
  const value = crypto.createHmac("sha256", env.JWT_SECRET).update(`protected-pin\n${source}`).digest("base64url").slice(0, 22);
  pinKeyCache = { value, expiresAt: Date.now() + 10_000 };
  return value;
}

export async function chromecastStreamingEnabled(): Promise<boolean> {
  return (await getSetting(chromecastEnabledKey)) === "true";
}

export function isRemoteStreamBufferMb(value: number): boolean {
  return (remoteStreamBufferOptionsMb as readonly number[]).includes(value);
}

// Read ahead per remote playback; read on every range request, so it is cached briefly.
export async function remoteStreamBufferMb(): Promise<number> {
  if (streamBufferCache && streamBufferCache.expiresAt > Date.now()) return streamBufferCache.value;
  const stored = Number(await getSetting(remoteStreamBufferKey));
  const value = isRemoteStreamBufferMb(stored) ? stored : remoteStreamBufferDefaultMb;
  streamBufferCache = { value, expiresAt: Date.now() + 10_000 };
  return value;
}

// The accent chosen in the web's Tema panel; the Companion paints its tray icon with it while it works.
export async function profileAccent(): Promise<AccentKey> {
  const stored = await getSetting(accentKey);
  return isAccentKey(stored) ? stored : "naranja";
}

export async function profileAccentColor(): Promise<string> {
  return accentColors[await profileAccent()];
}

export async function setProfileAccent(accent: AccentKey): Promise<void> {
  await setSetting(accentKey, accent);
}

type SecurityProfile = {
  hasPin: boolean;
  protectedFolderPatterns: string[];
  chromecastEnabled: boolean;
  remoteStreamBufferMb: number;
};

export async function protectedSecurityProfile(): Promise<SecurityProfile> {
  const storedHash = await getSetting(pinHashKey);
  return {
    hasPin: Boolean(storedHash || env.PROTECTED_FOLDER_PIN),
    protectedFolderPatterns: await protectedFolderPatterns(),
    chromecastEnabled: await chromecastStreamingEnabled(),
    remoteStreamBufferMb: await remoteStreamBufferMb()
  };
}

// Folders hidden today that would stop being hidden. Adding patterns only hides more.
export function removesProtectedPattern(current: string[], next: string[]): boolean {
  const kept = new Set(next.map((pattern) => pattern.toLowerCase()));
  return current.some((pattern) => !kept.has(pattern.toLowerCase()));
}

// The caller (routes/auth.ts) has already checked the current PIN when the change needs it.
export async function updateProtectedSecurityProfile(input: {
  newPin?: string;
  protectedFolderPatterns: string[];
  chromecastEnabled?: boolean;
  remoteStreamBufferMb?: number;
}): Promise<SecurityProfile> {
  if (input.newPin) await setSetting(pinHashKey, hashPin(input.newPin));

  const normalizedPatterns = normalizeProtectedPatterns(input.protectedFolderPatterns);
  await setSetting(patternsKey, JSON.stringify(normalizedPatterns));
  if (input.chromecastEnabled !== undefined) {
    await setSetting(chromecastEnabledKey, String(input.chromecastEnabled));
  }
  if (input.remoteStreamBufferMb !== undefined && isRemoteStreamBufferMb(input.remoteStreamBufferMb)) {
    await setSetting(remoteStreamBufferKey, String(input.remoteStreamBufferMb));
  }
  clearProtectedSettingsCache();
  return protectedSecurityProfile();
}
