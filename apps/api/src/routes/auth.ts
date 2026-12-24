import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { DEFAULT_POLICY, digitsOnly } from "@remotemorrow/protocol";
import type { User } from "../access.ts";
import { cookieName, cookieOptions, extendSession, readAuth, requireAuth, revokeSessions, startSession } from "../auth.ts";
import type { Ctx } from "../context.ts";
import { schema } from "../db/index.ts";
import { hashPassword, hashToken, randomToken, verifyDecoy, verifyPassword } from "../lib/crypto.ts";
import { AppError, badRequest, Limiter, parse } from "../lib/http.ts";
import { verifyTotp } from "../lib/totp.ts";
import type { GuestTicket } from "../hub.ts";

const { users, passwordResets, recoveryCodes, authSessions } = schema;

export const Username = z.string().trim().toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{2,31}$/, "Use 3 to 32 letters, numbers, dots, dashes or underscores, starting with a letter or number.");
export const Password = z.string().min(10, "Use at least 10 characters.").max(200);
export const Name = z.string().trim().min(1, "Enter a name.").max(80);

export const publicUser = (u: User) => ({
  id: u.id, name: u.name, username: u.username, role: u.role, twoFactor: !!u.totpEnabledAt, createdAt: u.createdAt,
});

/** Accepts an authenticator code or an unused recovery code, and burns whichever was used. */
export async function checkSecondFactor(ctx: Ctx, user: User, input: string): Promise<boolean> {
  if (!user.totpSecret) return false;
  const digits = digitsOnly(input);
  if (digits.length === 6 && /^[\d\s-]+$/.test(input)) {
    const step = verifyTotp(ctx.secrets.decrypt(user.totpSecret), digits, user.totpLastStep);
    if (step === null) return false;
    // The condition makes two simultaneous uses of one code race safely: only one row update wins.
    const won = await ctx.db.update(users).set({ totpLastStep: step }).where(and(eq(users.id, user.id), eq(users.totpLastStep, user.totpLastStep))).returning({ id: users.id });
    return won.length === 1;
  }
  const codeHash = ctx.secrets.codeHash("recovery", input.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const used = await ctx.db.update(recoveryCodes).set({ usedAt: new Date() })
    .where(and(eq(recoveryCodes.userId, user.id), eq(recoveryCodes.codeHash, codeHash), isNull(recoveryCodes.usedAt))).returning({ id: recoveryCodes.id });
  return used.length === 1;
}

/** The token travels in the fragment, which browsers never send to servers or in Referer headers. */
export async function createResetLink(ctx: Ctx, user: User): Promise<string> {
  const token = randomToken();
  await ctx.db.insert(passwordResets).values({ userId: user.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 3_600_000) });
  return `${ctx.config.publicUrl}/reset-password#${token}`;
}

export function authRoutes(app: FastifyInstance, ctx: Ctx): void {
  const { db, config, secrets } = ctx;
  const byAccountAndIp = new Limiter(10, 15 * 60_000);
  const byAccount = new Limiter(50, 15 * 60_000);
  const mfaAttempts = new Limiter(8, 15 * 60_000);
  const accessCodeFailures = new Limiter(200, 10 * 60_000);
  const strict = { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } };

  app.get("/api/auth/me", async (req, reply) => {
    const auth = await readAuth(ctx, req.cookies[cookieName(ctx, "session")]);
    if (auth) await extendSession(ctx, req, reply, auth);
    return { user: auth ? publicUser(auth.user) : null };
  });

  app.post("/api/auth/signup", strict, async (req, reply) => {
    if (!config.allowSignup) throw new AppError(403, "signup_closed", "New sign-ups are closed.");
    const { password, ...body } = parse(z.object({ name: Name, username: Username, password: Password }), req.body);
    const passwordHash = await hashPassword(password);
    const user = await db.transaction(async (tx) => {
      // One at a time, so that of two people signing up to a new site at once only one can be the first.
      await tx.execute(sql`select pg_advisory_xact_lock(7266)`);
      const role = (await tx.$count(users)) ? "user" : "admin";
      return (await tx.insert(users).values({ ...body, passwordHash, policy: DEFAULT_POLICY, role }).onConflictDoNothing().returning())[0];
    });
    if (!user) throw new AppError(409, "username_taken", "That username is taken. Choose another one.");
    await startSession(ctx, req, reply, user, { remember: false, mfa: false });
    return reply.code(201).send({ user: publicUser(user) });
  });

  app.post("/api/auth/login", strict, async (req, reply) => {
    const body = parse(z.object({ username: z.string().trim().toLowerCase().max(64), password: z.string().min(1).max(200), remember: z.boolean().default(false) }), req.body);
    const key = `${body.username}|${req.ip}`;
    byAccountAndIp.check(key);
    byAccount.check(body.username);
    const [user] = await db.select().from(users).where(eq(users.username, body.username));
    const valid = user ? await verifyPassword(user.passwordHash, body.password) : await verifyDecoy(body.password);
    if (!user || !valid) {
      byAccountAndIp.add(key);
      byAccount.add(body.username);
      if (user) await ctx.audit.record({ ownerId: user.id, actorName: "Unknown", action: "Sign-in Failed", detail: "Wrong password", ip: req.ip, status: "failed" });
      throw new AppError(401, "bad_credentials", "That username and password don't match.");
    }
    if (user.disabledAt) throw new AppError(403, "disabled", "This account has been disabled.");
    byAccountAndIp.clear(key);
    if (user.totpEnabledAt) {
      return { mfa: true, ticket: secrets.signTicket("mfa", { userId: user.id, remember: body.remember }, 5 * 60_000) };
    }
    await startSession(ctx, req, reply, user, { remember: body.remember, mfa: false });
    return { user: publicUser(user) };
  });

  app.post("/api/auth/mfa", strict, async (req, reply) => {
    const body = parse(z.object({ ticket: z.string().max(1000), code: z.string().trim().min(6).max(40) }), req.body);
    const ticket = secrets.readTicket<{ userId: string; remember: boolean }>("mfa", body.ticket);
    if (!ticket) throw new AppError(401, "expired", "Sign-in timed out. Enter your password again.");
    mfaAttempts.check(ticket.userId);
    const [user] = await db.select().from(users).where(eq(users.id, ticket.userId));
    if (!user || user.disabledAt || !(await checkSecondFactor(ctx, user, body.code))) {
      mfaAttempts.add(ticket.userId);
      throw new AppError(401, "bad_code", "That code isn't right. Codes change every 30 seconds and work once.");
    }
    mfaAttempts.clear(user.id);
    await startSession(ctx, req, reply, user, { remember: ticket.remember, mfa: true });
    return { user: publicUser(user) };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    const auth = await readAuth(ctx, req.cookies[cookieName(ctx, "session")]);
    if (auth) await revokeSessions(ctx, auth.user.id, { only: auth.session.id });
    return reply.clearCookie(cookieName(ctx, "session"), cookieOptions(ctx)).send({ ok: true });
  });

  app.post("/api/auth/reset-password", strict, async (req) => {
    const body = parse(z.object({ token: z.string().max(100), password: Password }), req.body);
    const [used] = await db.update(passwordResets).set({ usedAt: new Date() })
      .where(and(eq(passwordResets.tokenHash, hashToken(body.token)), isNull(passwordResets.usedAt), gt(passwordResets.expiresAt, new Date()))).returning();
    const [user] = used ? await db.select().from(users).where(eq(users.id, used.userId)) : [];
    if (!user) throw badRequest("This link has expired or was already used.", "bad_token");
    await db.update(users).set({ passwordHash: await hashPassword(body.password) }).where(eq(users.id, user.id));
    await revokeSessions(ctx, user.id);
    await ctx.audit.record({ ownerId: user.id, actorName: user.name, action: "Password Reset", detail: "With a link from an administrator", ip: req.ip, status: "success" });
    return { ok: true };
  });

  /** For a website that can't share its cookies with this server's own address, see `Hub.createPass`. */
  app.post("/api/socket-pass", async (req) => {
    const kind = parse(z.object({ guest: z.boolean() }), req.body).guest ? "guest" : "session";
    const cookie = req.cookies[cookieName(ctx, kind)];
    const valid = kind === "guest" ? secrets.readTicket<GuestTicket>("guest", cookie) : await readAuth(ctx, cookie);
    if (!cookie || !valid) throw new AppError(401, "unauthenticated", "Please sign in.");
    return { pass: ctx.hub.createPass(kind, cookie) };
  });

  // Signed-in devices ---------------------------------------------------------------------------

  app.get("/api/auth/sessions", async (req) => {
    const auth = await requireAuth(ctx, req);
    const rows = await db.select().from(authSessions).where(and(eq(authSessions.userId, auth.user.id), gt(authSessions.expiresAt, new Date())));
    return {
      sessions: rows.sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime()).map((s) => ({
        id: s.id, ip: s.ip, userAgent: s.userAgent, lastSeenAt: s.lastSeenAt, createdAt: s.createdAt, mfa: s.mfa, current: s.id === auth.session.id,
      })),
    };
  });

  app.delete("/api/auth/sessions/:id", async (req) => {
    const auth = await requireAuth(ctx, req);
    await revokeSessions(ctx, auth.user.id, { only: parse(z.object({ id: z.uuid() }), req.params).id });
    return { ok: true };
  });

  app.post("/api/auth/sessions/revoke-others", async (req) => {
    const auth = await requireAuth(ctx, req);
    await revokeSessions(ctx, auth.user.id, { except: auth.session.id });
    return { ok: true };
  });

  // Quick connect: a one-time code shown on the remote computer, no account needed ---------------

  app.post("/api/quick-connect", { config: { rateLimit: { max: 6, timeWindow: "1 minute" } } }, async (req: FastifyRequest, reply: FastifyReply) => {
    const body = parse(z.object({ code: z.string().transform(digitsOnly).pipe(z.string().length(6, "Enter the 6-digit code.")), name: Name }), req.body);
    // Caps guesses from many addresses at once. Approval at the computer is still required after a correct code.
    accessCodeFailures.check("all");
    const found = await ctx.hub.redeemAccessCode(body.code);
    if (!found) {
      accessCodeFailures.add("all");
      throw new AppError(404, "bad_code", "That code is wrong or has expired. Ask for a new one.");
    }
    const ticket: GuestTicket = { id: randomToken().slice(0, 22), name: body.name, deviceId: found.deviceId };
    reply.setCookie(cookieName(ctx, "guest"), secrets.signTicket("guest", ticket, 60 * 60_000), { ...cookieOptions(ctx), maxAge: 3600 });
    return found;
  });
}
