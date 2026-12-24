import { and, eq, gt, ne } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { User } from "./access.ts";
import type { Ctx } from "./context.ts";
import { schema } from "./db/index.ts";
import { hashToken, randomToken } from "./lib/crypto.ts";
import { AppError } from "./lib/http.ts";

export interface Auth { user: User; session: typeof schema.authSessions.$inferSelect }

const DAY = 86_400_000;
/** A remembered browser is signed out only after this long without a visit. */
const REMEMBERED = 90 * DAY;

export const cookieName = (ctx: Ctx, base: "session" | "guest") => `${ctx.config.production ? "__Host-" : ""}rm_${base}`;
export const cookieOptions = (ctx: Ctx) => ({ path: "/", httpOnly: true, sameSite: "lax", secure: ctx.config.production } as const);

export async function readAuth(ctx: Ctx, token: string | undefined): Promise<Auth | null> {
  if (!token) return null;
  const { users, authSessions } = schema;
  const [row] = await ctx.db.select({ user: users, session: authSessions }).from(authSessions)
    .innerJoin(users, eq(users.id, authSessions.userId))
    .where(and(eq(authSessions.tokenHash, hashToken(token)), gt(authSessions.expiresAt, new Date())));
  if (!row || row.user.disabledAt) return null;
  if (Date.now() - row.session.lastSeenAt.getTime() > 60_000) {
    await ctx.db.update(authSessions).set({ lastSeenAt: new Date() }).where(eq(authSessions.id, row.session.id));
  }
  return row;
}

export async function requireAuth(ctx: Ctx, req: FastifyRequest): Promise<Auth> {
  const auth = await readAuth(ctx, req.cookies[cookieName(ctx, "session")]);
  if (!auth) throw new AppError(401, "unauthenticated", "Please sign in.");
  return auth;
}

export async function requireAdmin(ctx: Ctx, req: FastifyRequest): Promise<Auth> {
  const auth = await requireAuth(ctx, req);
  if (auth.user.role !== "admin") throw new AppError(403, "forbidden", "Administrators only.");
  return auth;
}

export async function startSession(
  ctx: Ctx, req: FastifyRequest, reply: FastifyReply, user: User, options: { remember: boolean; mfa: boolean },
): Promise<void> {
  const token = randomToken();
  const ttl = options.remember ? REMEMBERED : DAY / 2;
  const userAgent = (req.headers["user-agent"] ?? "Unknown").slice(0, 300);
  await ctx.db.insert(schema.authSessions).values({
    userId: user.id, tokenHash: hashToken(token), mfa: options.mfa, remember: options.remember, ip: req.ip, userAgent, expiresAt: new Date(Date.now() + ttl),
  });
  reply.setCookie(cookieName(ctx, "session"), token, { ...cookieOptions(ctx), ...(options.remember ? { maxAge: ttl / 1000 } : {}) });
  await ctx.audit.record({ ownerId: user.id, actorName: user.name, action: "Signed In", detail: userAgent, ip: req.ip, status: "success" });
}

/** Moves a remembered browser's expiry forward, at most once a day. Called whenever a page loads. */
export async function extendSession(ctx: Ctx, req: FastifyRequest, reply: FastifyReply, { session }: Auth): Promise<void> {
  if (!session.remember || session.expiresAt.getTime() - Date.now() > REMEMBERED - DAY) return;
  await ctx.db.update(schema.authSessions).set({ expiresAt: new Date(Date.now() + REMEMBERED) }).where(eq(schema.authSessions.id, session.id));
  const name = cookieName(ctx, "session");
  reply.setCookie(name, req.cookies[name]!, { ...cookieOptions(ctx), maxAge: REMEMBERED / 1000 });
}

/** Deletes sign-ins and cuts anything they were running, including live remote sessions. */
export async function revokeSessions(ctx: Ctx, userId: string, options: { only?: string; except?: string } = {}): Promise<void> {
  const { authSessions } = schema;
  const removed = await ctx.db.delete(authSessions).where(and(
    eq(authSessions.userId, userId),
    options.only ? eq(authSessions.id, options.only) : undefined,
    options.except ? ne(authSessions.id, options.except) : undefined,
  )).returning({ id: authSessions.id });
  await ctx.hub.dropAuthSessions(userId, new Set(removed.map((r) => r.id)), !options.only);
}
