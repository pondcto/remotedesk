import { randomBytes } from "node:crypto";
import { and, count, eq, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { Policy } from "@remotemorrow/protocol";
import type { User } from "../access.ts";
import { cookieName, cookieOptions, requireAuth, revokeSessions } from "../auth.ts";
import type { Ctx } from "../context.ts";
import { schema } from "../db/index.ts";
import { hashPassword, randomToken, verifyPassword } from "../lib/crypto.ts";
import { AppError, badRequest, Limiter, notFound, parse } from "../lib/http.ts";
import { newTotpSecret, otpauthUrl, verifyTotp } from "../lib/totp.ts";
import { checkWebhookUrl } from "../webhooks.ts";
import { checkSecondFactor, Name, Password, publicUser } from "./auth.ts";

const { users, recoveryCodes, authSessions, webhooks } = schema;
const Id = z.object({ id: z.uuid() });

export function accountRoutes(app: FastifyInstance, ctx: Ctx): void {
  const { db, secrets } = ctx;
  const attempts = new Limiter(8, 15 * 60_000);

  async function confirmPassword(user: User, password: string): Promise<void> {
    attempts.check(user.id);
    if (!(await verifyPassword(user.passwordHash, password))) {
      attempts.add(user.id);
      throw new AppError(403, "bad_password", "That password isn't right.");
    }
    attempts.clear(user.id);
  }
  const log = (user: User, ip: string, action: string, detail: string) =>
    ctx.audit.record({ ownerId: user.id, actorName: user.name, action, detail, ip, status: "success" });

  app.patch("/api/account", async (req) => {
    const { user } = await requireAuth(ctx, req);
    const [updated] = await db.update(users).set(parse(z.object({ name: Name }), req.body)).where(eq(users.id, user.id)).returning();
    return { user: publicUser(updated!) };
  });

  app.post("/api/account/password", async (req) => {
    const { user, session } = await requireAuth(ctx, req);
    const body = parse(z.object({ current: z.string().max(200), password: Password }), req.body);
    await confirmPassword(user, body.current);
    await db.update(users).set({ passwordHash: await hashPassword(body.password) }).where(eq(users.id, user.id));
    await revokeSessions(ctx, user.id, { except: session.id });
    await log(user, req.ip, "Password Changed", "Other sign-ins were ended");
    return { ok: true };
  });

  app.post("/api/account/delete", async (req, reply) => {
    const { user } = await requireAuth(ctx, req);
    await confirmPassword(user, parse(z.object({ password: z.string().max(200) }), req.body).password);
    await ctx.hub.dropUser(user.id, { removed: true });
    await db.delete(users).where(eq(users.id, user.id));
    return reply.clearCookie(cookieName(ctx, "session"), cookieOptions(ctx)).send({ ok: true });
  });

  // Two-factor sign-in --------------------------------------------------------------------------

  app.post("/api/account/2fa/setup", async (req) => {
    const { user } = await requireAuth(ctx, req);
    if (user.totpEnabledAt) throw badRequest("Two-factor sign-in is already on.");
    await confirmPassword(user, parse(z.object({ password: z.string().max(200) }), req.body).password);
    const secret = newTotpSecret();
    await db.update(users).set({ totpSecret: secrets.encrypt(secret), totpLastStep: 0 }).where(eq(users.id, user.id));
    return { secret, url: otpauthUrl(secret, user.username) };
  });

  async function issueRecoveryCodes(userId: string): Promise<string[]> {
    const codes = Array.from({ length: 10 }, () => randomBytes(5).toString("hex"));
    await db.transaction(async (tx) => {
      await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
      await tx.insert(recoveryCodes).values(codes.map((c) => ({ userId, codeHash: secrets.codeHash("recovery", c) })));
    });
    return codes.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`);
  }

  app.post("/api/account/2fa/enable", async (req) => {
    const { user, session } = await requireAuth(ctx, req);
    const { code } = parse(z.object({ code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code.") }), req.body);
    if (user.totpEnabledAt || !user.totpSecret) throw badRequest("Start two-factor setup first.");
    attempts.check(user.id);
    const step = verifyTotp(secrets.decrypt(user.totpSecret), code, 0);
    if (step === null) {
      attempts.add(user.id);
      throw badRequest("That code isn't right. Check that your phone's clock is correct.", "bad_code");
    }
    await db.update(users).set({ totpEnabledAt: new Date(), totpLastStep: step }).where(eq(users.id, user.id));
    await db.update(authSessions).set({ mfa: true }).where(eq(authSessions.id, session.id));
    // Sockets remember how they signed in, so reconnect them with the new status.
    await revokeSessions(ctx, user.id, { except: session.id });
    await log(user, req.ip, "Two-Factor Enabled", "Authenticator app");
    return { recoveryCodes: await issueRecoveryCodes(user.id) };
  });

  app.post("/api/account/2fa/disable", async (req) => {
    const { user } = await requireAuth(ctx, req);
    const body = parse(z.object({ password: z.string().max(200), code: z.string().trim().max(40) }), req.body);
    if (!user.totpEnabledAt) throw badRequest("Two-factor sign-in is already off.");
    if (user.policy.strictTwoFactor) throw badRequest("Turn off Strict Two-Factor Authentication first.");
    await confirmPassword(user, body.password);
    if (!(await checkSecondFactor(ctx, user, body.code))) {
      attempts.add(user.id);
      throw badRequest("That code isn't right.", "bad_code");
    }
    await db.update(users).set({ totpSecret: null, totpEnabledAt: null }).where(eq(users.id, user.id));
    await db.delete(recoveryCodes).where(eq(recoveryCodes.userId, user.id));
    await db.update(authSessions).set({ mfa: false }).where(eq(authSessions.userId, user.id));
    await log(user, req.ip, "Two-Factor Disabled", "");
    return { ok: true };
  });

  app.post("/api/account/2fa/recovery-codes", async (req) => {
    const { user } = await requireAuth(ctx, req);
    if (!user.totpEnabledAt) throw badRequest("Turn on two-factor sign-in first.");
    await confirmPassword(user, parse(z.object({ password: z.string().max(200) }), req.body).password);
    await log(user, req.ip, "Recovery Codes Replaced", "");
    return { recoveryCodes: await issueRecoveryCodes(user.id) };
  });

  app.get("/api/account/2fa", async (req) => {
    const { user } = await requireAuth(ctx, req);
    const [left] = await db.select({ n: count() }).from(recoveryCodes).where(and(eq(recoveryCodes.userId, user.id), isNull(recoveryCodes.usedAt)));
    return { enabled: !!user.totpEnabledAt, recoveryCodesLeft: left?.n ?? 0 };
  });

  // Security policy -----------------------------------------------------------------------------

  app.get("/api/policy", async (req) => ({ policy: (await requireAuth(ctx, req)).user.policy }));

  app.patch("/api/policy", async (req) => {
    const { user } = await requireAuth(ctx, req);
    const change = parse(Policy.partial().strict(), req.body);
    if (change.strictTwoFactor && !user.totpEnabledAt) {
      throw badRequest("Turn on two-factor sign-in for your own account first, in My Profile.", "needs_2fa");
    }
    const policy = { ...user.policy, ...change };
    await db.update(users).set({ policy }).where(eq(users.id, user.id));
    ctx.hub.policyChanged(user.id, policy);
    await log(user, req.ip, "Security Policy Changed", Object.entries(change).map(([k, v]) => `${k}: ${v}`).join(", "));
    return { policy };
  });

  // Webhooks ------------------------------------------------------------------------------------

  const publicHook = (h: typeof webhooks.$inferSelect) => ({ id: h.id, url: h.url, active: h.active, lastStatus: h.lastStatus, lastDeliveryAt: h.lastDeliveryAt });
  const findHook = async (userId: string, params: unknown) => {
    const [hook] = await db.select().from(webhooks).where(and(eq(webhooks.id, parse(Id, params).id), eq(webhooks.userId, userId)));
    if (!hook) throw notFound("Webhook");
    return hook;
  };

  app.get("/api/webhooks", async (req) => {
    const { user } = await requireAuth(ctx, req);
    return { webhooks: (await db.select().from(webhooks).where(eq(webhooks.userId, user.id)).orderBy(webhooks.createdAt)).map(publicHook) };
  });

  app.post("/api/webhooks", async (req, reply) => {
    const { user } = await requireAuth(ctx, req);
    const { url } = parse(z.object({ url: z.string().trim().max(500) }), req.body);
    const invalid = checkWebhookUrl(url);
    if (invalid) throw badRequest(invalid);
    if ((await db.$count(webhooks, eq(webhooks.userId, user.id))) >= 10) throw badRequest("You can have up to 10 webhooks.");
    const secret = `whsec_${randomToken()}`;
    const [hook] = await db.insert(webhooks).values({ userId: user.id, url, secret: secrets.encrypt(secret) }).returning();
    return reply.code(201).send({ webhook: publicHook(hook!), secret });
  });

  app.patch("/api/webhooks/:id", async (req) => {
    const { user } = await requireAuth(ctx, req);
    const hook = await findHook(user.id, req.params);
    const [updated] = await db.update(webhooks).set(parse(z.object({ active: z.boolean() }), req.body)).where(eq(webhooks.id, hook.id)).returning();
    return { webhook: publicHook(updated!) };
  });

  app.post("/api/webhooks/:id/test", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const { user } = await requireAuth(ctx, req);
    return { status: await ctx.webhooks.send(await findHook(user.id, req.params), "test", { message: "Hello from RemoteMorrow" }, 1) };
  });

  app.delete("/api/webhooks/:id", async (req) => {
    const { user } = await requireAuth(ctx, req);
    await db.delete(webhooks).where(eq(webhooks.id, (await findHook(user.id, req.params)).id));
    return { ok: true };
  });
}
