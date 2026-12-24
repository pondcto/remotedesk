import type { IncomingMessage } from "node:http";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import { eq, lt } from "drizzle-orm";
import Fastify from "fastify";
import { Audit } from "./audit.ts";
import type { Config } from "./config.ts";
import type { Ctx } from "./context.ts";
import { openDatabase, schema } from "./db/index.ts";
import { Hub } from "./hub.ts";
import { Secrets } from "./lib/crypto.ts";
import { AppError } from "./lib/http.ts";
import { accountRoutes } from "./routes/account.ts";
import { activityRoutes } from "./routes/activity.ts";
import { authRoutes, createResetLink } from "./routes/auth.ts";
import { deviceRoutes } from "./routes/devices.ts";
import { systemRoutes } from "./routes/system.ts";
import { Webhooks } from "./webhooks.ts";

export async function buildApp(config: Config) {
  const app = Fastify({
    logger: { level: config.logLevel },
    // One hop: the reverse proxy in front. Anything a client puts in X-Forwarded-For beyond that is ignored.
    trustProxy: config.trustProxy ? (_address: string, hop: number) => hop === 0 : false,
    bodyLimit: 64 * 1024,
  });
  const { db, close } = await openDatabase(config);
  const secrets = new Secrets(config.secret);
  const ctx = { config, db, secrets, log: app.log, audit: new Audit(db), webhooks: new Webhooks(db, secrets, app.log) } as Ctx;
  ctx.hub = new Hub(ctx);

  const { clientIpHeader } = config;
  if (clientIpHeader) {
    // Ahead of everything else, so logs, limits and the audit trail all see the visitor rather than the hosting provider.
    const adopt = (req: IncomingMessage) => void (req.headers["x-forwarded-for"] = String(req.headers[clientIpHeader] ?? ""));
    app.server.prependListener("request", adopt);
    app.server.prependListener("upgrade", adopt);
  }

  await app.register(helmet, { contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } } });
  await app.register(cookie);
  await app.register(rateLimit, { max: 600, timeWindow: "1 minute" });

  app.addHook("onRequest", async (req, reply) => {
    const { origin } = req.headers;
    const ours = !!origin && config.origins.has(origin);
    // The website may live on another address than this API, such as remotemorrow.com and api.remotemorrow.com.
    reply.header("vary", "Origin");
    if (ours) reply.header("access-control-allow-origin", origin).header("access-control-allow-credentials", "true");
    if (req.method === "OPTIONS") {
      if (ours) reply.header("access-control-allow-methods", "GET, POST, PATCH, DELETE").header("access-control-allow-headers", "content-type").header("access-control-max-age", "7200");
      return reply.code(204).send();
    }
    // Cookies are SameSite=Lax; requiring our own origin on every change closes what that leaves open.
    const safe = req.method === "GET" || req.method === "HEAD" || req.url.startsWith("/api/host/");
    if (!safe && !ours) throw new AppError(403, "bad_origin", "This request came from another site.");
  });
  app.addHook("onSend", async (req, reply) => {
    if (!req.url.startsWith("/api/downloads/")) reply.header("cache-control", "no-store");
  });
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: { code: "not_found", message: "Not found." } }));
  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    const status = err instanceof AppError ? err.status : (err.statusCode ?? 500);
    if (status >= 500) req.log.error({ err }, "request failed");
    const code = err instanceof AppError ? err.code : status === 429 ? "rate_limited" : "error";
    const message = status >= 500 ? "Something went wrong. Please try again." : status === 429 ? "Too many requests. Please wait a moment and try again." : err.message;
    return reply.code(status).send({ error: { code, message } });
  });

  authRoutes(app, ctx);
  accountRoutes(app, ctx);
  deviceRoutes(app, ctx);
  activityRoutes(app, ctx);
  systemRoutes(app, ctx);

  ctx.hub.attach(app.server, (req: IncomingMessage) => {
    const forwarded = config.trustProxy ? req.headers["x-forwarded-for"]?.toString().split(",").at(-1)?.trim() : undefined;
    return forwarded || (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
  });

  if (config.resetPasswordFor) {
    const [user] = await db.select().from(schema.users).where(eq(schema.users.username, config.resetPasswordFor));
    if (user) app.log.warn(`Password reset link for ${user.username}, good for one hour: ${await createResetLink(ctx, user)}`);
    else app.log.warn(`RESET_PASSWORD_FOR: there is no account called ${config.resetPasswordFor}`);
  }
  if (config.relay) await ctx.hub.relay!.listen(config.relay.port, config.host);

  const cleanup = setInterval(() => {
    const now = new Date();
    void Promise.all([
      db.delete(schema.authSessions).where(lt(schema.authSessions.expiresAt, now)),
      db.delete(schema.passwordResets).where(lt(schema.passwordResets.expiresAt, now)),
      db.delete(schema.pairingCodes).where(lt(schema.pairingCodes.expiresAt, now)),
      db.delete(schema.accessCodes).where(lt(schema.accessCodes.expiresAt, now)),
    ]).catch((err) => app.log.error({ err }, "cleanup failed"));
  }, 60 * 60_000);

  // Open sockets hold the HTTP server open, so they have to go before it closes, not after.
  app.addHook("preClose", async () => ctx.hub.close());
  app.addHook("onClose", async () => {
    clearInterval(cleanup);
    await close();
  });
  return { app, ctx };
}
