import crypto from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { env } from "./env.js";
import { prisma } from "./prisma.js";
import { clearRateLimit, rateLimit } from "./security.js";
import { constantTimeHashEqual, hashAgentSecret } from "./agent-credentials.js";
import { isSessionRevoked, revokeSession } from "./session-revocation.js";
import { isDeviceRevoked } from "./app-devices.js";
import { protectedPinKey } from "./protected-settings.js";

declare module "fastify" {
  interface FastifyRequest {
    /** The current PIN's key, read only when the request carries a protected-folder unlock. */
    currentProtectedPinKey?: string;
  }
}

const cookieName = "videocat_session";
const protectedFolderCookieName = "videocat_protected_folder";
const jwtIssuer = "videocat";
const webAudience = "videocat-web";
const protectedAudience = "videocat-protected-folder";
const castStreamAudience = "videocat-cast-stream";
const companionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type AgentCredentialVerification = {
  ok: false;
  statusCode: 400 | 401 | 403;
  message: string;
} | {
  ok: true;
  authMode: "legacy" | "paired";
};

function constantTimeEqual(a: string, b: string): boolean {
  const aBuffer = crypto.createHash("sha256").update(a).digest();
  const bBuffer = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(aBuffer, bBuffer);
}

function clientKey(request: FastifyRequest, scope: string): string {
  return `${scope}:${request.ip}`;
}

function verifyJwt(token: string, audience: string): JwtPayload {
  const payload = jwt.verify(token, env.JWT_SECRET, {
    issuer: jwtIssuer,
    audience,
    algorithms: ["HS256"]
  });
  if (typeof payload === "string") throw new Error("Invalid token payload");
  return payload;
}

export function isValidAdminLogin(username: string, password: string): boolean {
  return constantTimeEqual(username, env.ADMIN_USER) && constantTimeEqual(password, env.ADMIN_PASSWORD);
}

// Ties a session to the admin password it was opened with: changing ADMIN_PASSWORD closes every
// open session. Derived with JWT_SECRET, so the token does not reveal anything about the password.
export function passwordFingerprint(): string {
  return crypto.createHmac("sha256", env.JWT_SECRET).update(`${env.ADMIN_USER}\n${env.ADMIN_PASSWORD}`).digest("base64url").slice(0, 22);
}

// [deviceId]: the phone whose fingerprint opened this session (app-devices.ts). Revoking the phone
// closes it, and so does Salir in the app.
export function signSession(username: string, deviceId?: string): string {
  return jwt.sign({ role: "admin", pw: passwordFingerprint(), ...(deviceId ? { dev: deviceId } : {}) }, env.JWT_SECRET, {
    subject: username,
    issuer: jwtIssuer,
    audience: webAudience,
    algorithm: "HS256",
    expiresIn: "12h",
    jwtid: crypto.randomUUID()
  });
}

// Salir: the session's token stops working everywhere, not only in this browser.
export async function revokeWebSession(request: FastifyRequest): Promise<void> {
  const token = request.cookies[cookieName];
  if (!token) return;
  try {
    const payload = verifyJwt(token, webAudience);
    if (payload.jti && payload.exp) await revokeSession(payload.jti, new Date(payload.exp * 1000));
  } catch {
    // An invalid or expired token needs nothing more than clearing the cookie.
  }
}

export function isValidProtectedFolderPin(pin: string): boolean {
  return constantTimeEqual(pin, env.PROTECTED_FOLDER_PIN);
}

// [pinKey] (protectedPinKey()) records which PIN was typed, so a phone is given the protected
// folders only for the current one.
export function signProtectedFolderUnlock(pinKey?: string): string {
  return jwt.sign({ scope: "protected-folder", ...(pinKey ? { pk: pinKey } : {}) }, env.JWT_SECRET, {
    issuer: jwtIssuer,
    audience: protectedAudience,
    algorithm: "HS256",
    expiresIn: "12h"
  });
}

export function signCastStreamAccess(sessionId: string, username: string, expiresAt: Date): string {
  const expiresIn = Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  return jwt.sign({ scope: "cast-stream", sessionId }, env.JWT_SECRET, {
    subject: username,
    issuer: jwtIssuer,
    audience: castStreamAudience,
    algorithm: "HS256",
    expiresIn
  });
}

export function authenticatedCastStreamUsername(token: string | undefined, sessionId: string): string | null {
  if (!token) return null;
  try {
    const payload = verifyJwt(token, castStreamAudience);
    return payload.scope === "cast-stream" && payload.sessionId === sessionId && payload.sub === env.ADMIN_USER
      ? payload.sub
      : null;
  } catch {
    return null;
  }
}

/** The PIN key of this browser's protected-folder unlock, or null without a current unlock. */
export function protectedFolderUnlockKey(request: FastifyRequest): string | null {
  const token = request.cookies[protectedFolderCookieName];
  if (!token) return null;
  try {
    const payload = verifyJwt(token, protectedAudience);
    return payload.scope === "protected-folder" && typeof payload.pk === "string" ? payload.pk : null;
  } catch {
    return null;
  }
}

// Every request that carries an unlock reads the current PIN's key first (a hook in app.ts), so the
// synchronous check below can refuse an unlock made with an earlier PIN.
export async function loadCurrentProtectedPinKey(request: FastifyRequest): Promise<void> {
  if (request.cookies[protectedFolderCookieName]) request.currentProtectedPinKey = await protectedPinKey();
}

export function isProtectedFolderUnlocked(request: FastifyRequest): boolean {
  const token = request.cookies[protectedFolderCookieName];
  if (!token || !request.currentProtectedPinKey) return false;

  try {
    const payload = verifyJwt(token, protectedAudience);
    return payload.scope === "protected-folder" && payload.pk === request.currentProtectedPinKey;
  } catch {
    return false;
  }
}

export async function requireWebAuth(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!authenticatedWebUsername(request)) {
    await reply.code(401).send({ message: "Invalid session" });
  }
}

function webSession(request: FastifyRequest): JwtPayload | null {
  const token = request.cookies[cookieName] ?? request.headers.authorization?.replace(/^Bearer\s+/i, "");
  if (!token) return null;
  try {
    const payload = verifyJwt(token, webAudience);
    if (payload.role !== "admin" || payload.sub !== env.ADMIN_USER) return null;
    if (payload.pw !== passwordFingerprint() || isSessionRevoked(payload.jti)) return null;
    if (typeof payload.dev === "string" && isDeviceRevoked(payload.dev)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function authenticatedWebUsername(request: FastifyRequest): string | null {
  return webSession(request)?.sub ?? null;
}

/** The phone whose fingerprint opened this session, when one did. */
export function webSessionDevice(request: FastifyRequest): string | null {
  const device = webSession(request)?.dev;
  return typeof device === "string" ? device : null;
}

export async function requireAgentAuth(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const limitKey = clientKey(request, "agent-auth");
  const current = rateLimit(limitKey, 60, 60 * 1000);
  if (!current.allowed) {
    await reply
      .code(429)
      .header("Retry-After", String(current.retryAfterSeconds))
      .send({ message: "Too many agent authentication attempts" });
    return;
  }

  const header = request.headers.authorization;
  const token = header?.replace(/^Bearer\s+/i, "") ?? "";
  const headerValue = request.headers["x-videocat-companion-id"];
  const companionId = typeof headerValue === "string" ? headerValue : undefined;
  const verification = await verifyAgentCredentials(token, companionId);
  if (!verification.ok) {
    await reply.code(verification.statusCode).send({ message: verification.message });
    return;
  }

  clearRateLimit(limitKey);
}

export async function verifyAgentCredentials(
  token: string,
  companionId?: string,
  options: { requirePaired?: boolean } = {}
): Promise<AgentCredentialVerification> {
  if (companionId && !companionIdPattern.test(companionId)) {
    return { ok: false, statusCode: 400, message: "Invalid companion identity" };
  }

  const legacyAuthenticated = constantTimeEqual(token, env.AGENT_TOKEN);
  if (!legacyAuthenticated && !companionId) {
    return { ok: false, statusCode: 401, message: "Invalid agent credentials" };
  }

  if (!companionId) {
    if (options.requirePaired) return { ok: false, statusCode: 401, message: "Individual Companion credentials required" };
    return { ok: true, authMode: "legacy" };
  }

  const companion = await prisma.companionAgent.findUnique({
    where: { installationId: companionId },
    select: { revokedAt: true, credentialHash: true }
  });
  if (companion?.revokedAt) {
    return { ok: false, statusCode: 403, message: "Companion identity revoked" };
  }

  if (legacyAuthenticated) {
    if (options.requirePaired) return { ok: false, statusCode: 401, message: "Individual Companion credentials required" };
    return { ok: true, authMode: "legacy" };
  }

  const presentedHash = hashAgentSecret(token);
  if (!companion?.credentialHash || !constantTimeHashEqual(presentedHash, companion.credentialHash)) {
    return { ok: false, statusCode: 401, message: "Invalid agent credentials" };
  }

  return { ok: true, authMode: "paired" };
}

export function setSessionCookie(reply: FastifyReply, token: string): void {
  reply.setCookie(cookieName, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.COOKIE_SECURE ?? process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 12
  });
}

export function setProtectedFolderCookie(reply: FastifyReply, token: string): void {
  reply.setCookie(protectedFolderCookieName, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.COOKIE_SECURE ?? process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 12
  });
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(cookieName, { path: "/" });
  reply.clearCookie(protectedFolderCookieName, { path: "/" });
}

export function clearProtectedFolderCookie(reply: FastifyReply): void {
  reply.clearCookie(protectedFolderCookieName, { path: "/" });
}

export async function enforceLoginRateLimit(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const current = rateLimit(clientKey(request, "login"), 8, 15 * 60 * 1000);
  if (!current.allowed) {
    await reply
      .code(429)
      .header("Retry-After", String(current.retryAfterSeconds))
      .send({ message: "Too many login attempts. Try again later." });
  }
}

export async function enforceDeviceLoginRateLimit(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const current = rateLimit(clientKey(request, "device-login"), 20, 15 * 60 * 1000);
  if (!current.allowed) {
    await reply
      .code(429)
      .header("Retry-After", String(current.retryAfterSeconds))
      .send({ message: "Too many sign-in attempts. Try again later." });
  }
}

export function clearDeviceLoginRateLimit(request: FastifyRequest): void {
  clearRateLimit(clientKey(request, "device-login"));
}

export function clearLoginRateLimit(request: FastifyRequest): void {
  clearRateLimit(clientKey(request, "login"));
}

export async function enforceProtectedPinRateLimit(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const current = rateLimit(clientKey(request, "protected-pin"), 6, 15 * 60 * 1000);
  if (!current.allowed) {
    await reply
      .code(429)
      .header("Retry-After", String(current.retryAfterSeconds))
      .send({ message: "Too many PIN attempts. Try again later." });
  }
}

export function clearProtectedPinRateLimit(request: FastifyRequest): void {
  clearRateLimit(clientKey(request, "protected-pin"));
}
