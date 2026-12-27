import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { isAccentKey, type AccentKey } from "@videocat/shared";
import { env } from "../lib/env.js";
import { deviceLoginDays, enrollDevice, grantProtectedFolders, listDevices, revokeDevice, signInDevice } from "../lib/app-devices.js";
import {
  clearDeviceLoginRateLimit,
  clearLoginRateLimit,
  clearProtectedFolderCookie,
  clearProtectedPinRateLimit,
  clearSessionCookie,
  enforceDeviceLoginRateLimit,
  enforceLoginRateLimit,
  enforceProtectedPinRateLimit,
  isProtectedFolderUnlocked,
  isValidAdminLogin,
  passwordFingerprint,
  protectedFolderUnlockKey,
  requireWebAuth,
  revokeWebSession,
  setProtectedFolderCookie,
  setSessionCookie,
  signProtectedFolderUnlock,
  signSession,
  webSessionDevice
} from "../lib/auth.js";
import {
  isRemoteStreamBufferMb,
  setProfileAccent,
  isValidProtectedFolderPin,
  normalizeProtectedPatterns,
  protectedFolderPatterns,
  protectedPinKey,
  protectedSecurityProfile,
  removesProtectedPattern,
  updateProtectedSecurityProfile
} from "../lib/protected-settings.js";

const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1)
});

const deviceEnrollSchema = z.object({
  name: z.string().trim().min(1).max(80),
  replaces: z.string().uuid().optional()
});

const deviceSignInSchema = z.object({
  id: z.string().uuid(),
  token: z.string().min(32).max(128)
});

const deviceParamsSchema = z.object({ id: z.string().uuid() });

const protectedFolderUnlockSchema = z.object({
  pin: z.string().regex(/^\d{4}$/)
});

const profileSecuritySchema = z.object({
  currentPin: z.string().regex(/^\d{4}$/).optional().or(z.literal("")),
  newPin: z.string().regex(/^\d{4}$/).optional().or(z.literal("")),
  protectedFolderPatterns: z.array(z.string().trim().min(1).max(80)).max(50),
  chromecastEnabled: z.boolean().optional(),
  remoteStreamBufferMb: z.number().int().refine(isRemoteStreamBufferMb, "Unsupported buffer size").optional()
});

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post("/api/auth/login", { preHandler: enforceLoginRateLimit }, async (request, reply) => {
    const body = loginSchema.parse(request.body);
    if (!isValidAdminLogin(body.username, body.password)) {
      return reply.code(401).send({ message: "Invalid username or password" });
    }

    clearLoginRateLimit(request);
    setSessionCookie(reply, signSession(body.username));
    return { user: { username: body.username } };
  });

  app.post("/api/auth/logout", async (request, reply) => {
    // Salir in the Android app also ends its fingerprint sign-in: the password is needed again.
    const device = webSessionDevice(request);
    if (device) await revokeDevice(device);
    await revokeWebSession(request);
    clearSessionCookie(reply);
    return { ok: true };
  });

  app.get("/api/auth/me", { preHandler: requireWebAuth }, async () => {
    return { user: { username: "admin" } };
  });

  // The Android app, signed in with the password and with its fingerprint lock on: from now on the
  // fingerprint signs in for deviceLoginDays. The protected folders come along only when the PIN
  // was typed in this session, so the password alone never opens them.
  app.post("/api/auth/devices", { preHandler: requireWebAuth }, async (request, reply) => {
    const body = deviceEnrollSchema.parse(request.body);
    const pinKey = await protectedPinKey();
    const unlockKey = protectedFolderUnlockKey(request);
    const device = await enrollDevice({
      name: body.name,
      replaces: body.replaces,
      passwordKey: passwordFingerprint(),
      protectedPinKey: unlockKey !== null && unlockKey === pinKey ? pinKey : null
    });
    setSessionCookie(reply, signSession(env.ADMIN_USER, device.id));
    return { ...device, days: deviceLoginDays };
  });

  // The fingerprint opened the phone's token: a fresh session, and the protected folders unlocked
  // when the phone has them.
  app.post("/api/auth/device-session", { preHandler: enforceDeviceLoginRateLimit }, async (request, reply) => {
    const body = deviceSignInSchema.parse(request.body);
    const pinKey = await protectedPinKey();
    const result = await signInDevice({ id: body.id, token: body.token, passwordKey: passwordFingerprint(), pinKey });
    if (!result.ok) {
      return reply.code(401).send({ message: "Sign in with the password again", reason: result.reason });
    }
    clearDeviceLoginRateLimit(request);
    setSessionCookie(reply, signSession(env.ADMIN_USER, body.id));
    if (result.protectedFolders) setProtectedFolderCookie(reply, signProtectedFolderUnlock(pinKey));
    return { ok: true, expiresAt: result.expiresAt, protectedFolders: result.protectedFolders };
  });

  app.get("/api/auth/devices", { preHandler: requireWebAuth }, async (request) => {
    const devices = await listDevices({ passwordKey: passwordFingerprint(), pinKey: await protectedPinKey() });
    return { devices, current: webSessionDevice(request), days: deviceLoginDays };
  });

  app.delete("/api/auth/devices/:id", { preHandler: requireWebAuth }, async (request) => {
    const { id } = deviceParamsSchema.parse(request.params);
    return { ok: true, revoked: await revokeDevice(id) };
  });

  app.get("/api/protected-folder/status", { preHandler: requireWebAuth }, async (request) => {
    return { unlocked: isProtectedFolderUnlocked(request) };
  });

  app.post("/api/protected-folder/unlock", { preHandler: [requireWebAuth, enforceProtectedPinRateLimit] }, async (request, reply) => {
    const body = protectedFolderUnlockSchema.parse(request.body);
    if (!(await isValidProtectedFolderPin(body.pin))) {
      clearProtectedFolderCookie(reply);
      return reply.code(401).send({ message: "Invalid PIN" });
    }

    clearProtectedPinRateLimit(request);
    const pinKey = await protectedPinKey();
    setProtectedFolderCookie(reply, signProtectedFolderUnlock(pinKey));
    // Typed on a phone that signs in with the fingerprint: the fingerprint opens them from now on.
    const device = webSessionDevice(request);
    if (device) await grantProtectedFolders(device, pinKey);
    return { ok: true, unlocked: true };
  });

  // The web sends its accent when it changes (and once per visit), for the Companion's tray icon.
  app.put("/api/profile/appearance", { preHandler: requireWebAuth }, async (request) => {
    const body = z.object({ accent: z.string().refine(isAccentKey, "Unknown accent") }).parse(request.body);
    await setProfileAccent(body.accent as AccentKey);
    return { ok: true, accent: body.accent };
  });

  app.get("/api/profile/security", { preHandler: requireWebAuth }, async () => {
    return protectedSecurityProfile();
  });

  app.patch("/api/profile/security", { preHandler: requireWebAuth }, async (request, reply) => {
    const body = profileSecuritySchema.parse(request.body);
    const patterns = normalizeProtectedPatterns(body.protectedFolderPatterns);
    // A session alone never opens the protected folders: a new PIN always needs the current one, and
    // uncovering a folder needs it too unless this browser has already unlocked them. Checked before
    // anything is saved, with the same limit of attempts as unlocking.
    const uncovers = removesProtectedPattern(await protectedFolderPatterns(), patterns) && !isProtectedFolderUnlocked(request);
    if (body.newPin || uncovers) {
      if (!body.currentPin) return reply.code(403).send({ message: "Current PIN is required", reason: "pin_required" });
      await enforceProtectedPinRateLimit(request, reply);
      if (reply.sent) return reply;
      if (!(await isValidProtectedFolderPin(body.currentPin))) return reply.code(403).send({ message: "Current PIN is incorrect", reason: "pin_incorrect" });
      clearProtectedPinRateLimit(request);
    }
    const profile = await updateProtectedSecurityProfile({
      newPin: body.newPin || undefined,
      protectedFolderPatterns: patterns,
      chromecastEnabled: body.chromecastEnabled,
      remoteStreamBufferMb: body.remoteStreamBufferMb
    });
    if (body.newPin) clearProtectedFolderCookie(reply);
    return profile;
  });
}
