import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import { ZodError } from "zod";
import { env } from "./lib/env.js";
import { trustProxySetting } from "./lib/trust-proxy.js";
import { loadRevokedSessions } from "./lib/session-revocation.js";
import { loadRevokedDevices } from "./lib/app-devices.js";
import { applySecurityHeaders, redactUrlSecrets, requireTrustedOrigin } from "./lib/security.js";
import { loadCurrentProtectedPinKey } from "./lib/auth.js";
import { refreshProtectedPatterns } from "./lib/protected-paths.js";
import { agentRoutes } from "./routes/agent.js";
import { authRoutes } from "./routes/auth.js";
import { catalogRoutes } from "./routes/catalog.js";
import { transferRoutes } from "./routes/transfers.js";
import { safeReturnPath } from "./lib/safe-return.js";
import { activityRoutes } from "./routes/activity.js";
import { companionRoutes } from "./routes/companions.js";
import { streamRoutes } from "./routes/streams.js";
import { versionRoutes } from "./routes/version.js";
import { storageRoutes } from "./routes/storage.js";
import { diskHealthRoutes } from "./routes/disk-health.js";
import { thumbnailSizeRoutes } from "./routes/thumbnail-size.js";
import { diskFreshnessRoutes } from "./routes/disk-freshness.js";
import { installCompanionControlTunnel } from "./lib/companion-control-tunnel.js";

export async function buildApp(options: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger === false ? false : {
      serializers: {
        req: (request) => ({
          method: request.method,
          url: redactUrlSecrets(request.url),
          host: request.host,
          remoteAddress: request.ip,
          remotePort: request.socket?.remotePort
        })
      }
    },
    bodyLimit: 1024 * 1024 * 25,
    connectionTimeout: 10_000,
    requestTimeout: 120_000,
    trustProxy: trustProxySetting(env.TRUST_PROXY, env.TRUST_PROXY_CIDRS).trust
  });

  await app.register(cors, {
    origin: env.WEB_ORIGIN.split(",").map((origin) => origin.trim()),
    credentials: true
  });
  await app.register(cookie);
  await app.register(multipart, {
    limits: {
      fileSize: 1024 * 1024 * 10
    }
  });

  app.addHook("onRequest", applySecurityHeaders);
  app.addHook("onRequest", async (request, reply) => {
    reply.header("X-Request-Id", request.id);
  });
  app.addHook("preHandler", requireTrustedOrigin);
  app.addHook("preHandler", loadCurrentProtectedPinKey);
  app.addHook("preHandler", async (request) => {
    // Without the database the last list read (or the one in .env) keeps applying.
    if (request.url !== "/api/health") await refreshProtectedPatterns().catch(() => undefined);
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      return reply.code(400).send({ message: "Invalid request", issues: error.issues });
    }

    const errorLike = error as { statusCode?: unknown; message?: unknown };
    const statusCode = typeof errorLike.statusCode === "number" ? errorLike.statusCode : 500;
    if (statusCode >= 500) {
      app.log.error(error);
      return reply.code(500).send({ message: "Internal server error" });
    }

    return reply.code(statusCode).send({ message: typeof errorLike.message === "string" ? errorLike.message : "Request failed" });
  });

  try {
    await loadRevokedSessions();
  } catch (error) {
    app.log.warn({ err: error }, "Closed sessions could not be loaded; sessions closed before this start stay valid until they expire");
  }

  try {
    await loadRevokedDevices();
  } catch (error) {
    app.log.warn({ err: error }, "Revoked phones could not be loaded; their open sessions stay valid until they expire");
  }

  installCompanionControlTunnel(app);
  app.get("/api/health", async () => ({ ok: true }));
  // A top-level visit here goes through whatever access proxy sits in front of VideoCAT (it shows
  // its own sign-in when the session expired) and then comes back to the page the person was on.
  app.get("/api/session/return", async (request, reply) => {
    const { to } = (request.query ?? {}) as { to?: unknown };
    return reply.header("Cache-Control", "no-store").redirect(safeReturnPath(to), 303);
  });
  await app.register(authRoutes);
  await app.register(companionRoutes);
  await app.register(streamRoutes);
  await app.register(agentRoutes);
  await app.register(catalogRoutes);
  await app.register(transferRoutes);
  await app.register(activityRoutes);
  await app.register(versionRoutes);
  await app.register(storageRoutes);
  await app.register(diskHealthRoutes);
  await app.register(thumbnailSizeRoutes);
  await app.register(diskFreshnessRoutes);

  return app;
}
