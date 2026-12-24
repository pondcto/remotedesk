import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { and, count, desc, eq, ilike, or, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAdmin, revokeSessions } from "../auth.ts";
import type { Ctx } from "../context.ts";
import { schema } from "../db/index.ts";
import { badRequest, notFound, parse } from "../lib/http.ts";
import { createResetLink } from "./auth.ts";

const { users, devices, remoteSessions } = schema;

/** Installer kinds the release build produces, newest file of each kind wins. */
const INSTALLERS = [
  { os: "windows", kind: "exe", match: /^[\w.-]+\.exe$/ },
  { os: "macos", kind: "dmg", match: /^[\w.-]+\.dmg$/ },
  { os: "linux", kind: "appimage", match: /^[\w.-]+\.AppImage$/ },
  { os: "linux", kind: "deb", match: /^[\w.-]+\.deb$/ },
  { os: "linux", kind: "rpm", match: /^[\w.-]+\.rpm$/ },
] as const;

interface Installer { os: string; kind: string; name: string; size: number; url: string }

export function systemRoutes(app: FastifyInstance, ctx: Ctx): void {
  const { db, config, hub } = ctx;

  app.get("/api/health", { config: { rateLimit: false } }, async () => {
    await db.execute(sql`select 1`);
    return { ok: true };
  });

  /** The latest release is asked for at most every ten minutes, and kept while GitHub can't be reached. */
  let release: { at: number; files: Installer[] } = { at: 0, files: [] };
  async function released(repo: string): Promise<Installer[]> {
    if (Date.now() - release.at < 10 * 60_000) return release.files;
    release.at = Date.now();
    try {
      const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: { accept: "application/vnd.github+json", "user-agent": "installer-list" }, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
      const { assets } = z.object({ assets: z.array(z.object({ name: z.string(), size: z.number(), browser_download_url: z.url({ protocol: /^https$/ }) })) }).parse(await res.json());
      release.files = INSTALLERS.flatMap(({ os, kind, match }) => {
        const asset = assets.find((x) => match.test(x.name));
        return asset ? [{ os, kind, name: asset.name, size: asset.size, url: asset.browser_download_url }] : [];
      });
    } catch (err) {
      app.log.error({ err }, "reading the installer release failed");
    }
    return release.files;
  }

  async function installers(): Promise<Installer[]> {
    if (config.downloadsRepo) return released(config.downloadsRepo);
    const names = await readdir(config.downloadsDir).catch(() => [] as string[]);
    const files = await Promise.all(names.map(async (name) => ({ name, info: await stat(join(config.downloadsDir, name)) })));
    return INSTALLERS.flatMap(({ os, kind, match }) => {
      const newest = files.filter((f) => f.info.isFile() && match.test(f.name)).sort((a, b) => b.info.mtimeMs - a.info.mtimeMs)[0];
      return newest ? [{ os, kind, name: newest.name, size: newest.info.size, url: `/api/downloads/${newest.name}` }] : [];
    });
  }

  app.get("/api/downloads", async () => ({ installers: await installers() }));

  app.get("/api/downloads/:name", async (req, reply) => {
    const { name } = parse(z.object({ name: z.string().max(200) }), req.params);
    // Only names from the listing are served, so the parameter can't walk the file system.
    const file = config.downloadsRepo ? undefined : (await installers()).find((f) => f.name === name);
    if (!file) throw notFound("Download");
    return reply.type("application/octet-stream").header("content-length", file.size)
      .header("content-disposition", `attachment; filename="${file.name}"`).send(createReadStream(join(config.downloadsDir, file.name)));
  });

  // Administration --------------------------------------------------------------------------------

  app.get("/api/admin/overview", async (req) => {
    await requireAdmin(ctx, req);
    const [[u], [d], [s]] = await Promise.all([
      db.select({ n: count() }).from(users), db.select({ n: count() }).from(devices), db.select({ n: count() }).from(remoteSessions),
    ]);
    return { users: u!.n, devices: d!.n, sessions: s!.n, live: hub.counts() };
  });

  app.get("/api/admin/users", async (req) => {
    await requireAdmin(ctx, req);
    const { q, page } = parse(z.object({ q: z.string().trim().max(100).default(""), page: z.coerce.number().int().min(0).default(0) }), req.query);
    const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    const rows = await db.select({
      id: users.id, name: users.name, username: users.username, role: users.role, createdAt: users.createdAt, disabledAt: users.disabledAt,
      twoFactor: sql<boolean>`${users.totpEnabledAt} is not null`, devices: count(devices.id),
    }).from(users).leftJoin(devices, eq(devices.ownerId, users.id))
      .where(q ? or(ilike(users.username, like), ilike(users.name, like)) : undefined).groupBy(users.id).orderBy(desc(users.createdAt)).limit(51).offset(page * 50);
    return { users: rows.slice(0, 50), more: rows.length > 50 };
  });

  app.patch("/api/admin/users/:id", async (req) => {
    const admin = await requireAdmin(ctx, req);
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const body = parse(z.object({ disabled: z.boolean().optional(), role: z.enum(["user", "admin"]).optional() }).strict(), req.body);
    if (id === admin.user.id) throw badRequest("You can't change your own administrator account here.");
    const [user] = await db.update(users).set({
      ...(body.role ? { role: body.role } : {}), ...(body.disabled === undefined ? {} : { disabledAt: body.disabled ? new Date() : null }),
    }).where(and(eq(users.id, id))).returning();
    if (!user) throw notFound("User");
    if (body.disabled) {
      await revokeSessions(ctx, id);
      await hub.dropUser(id, { removed: false });
    }
    await ctx.audit.record({ ownerId: admin.user.id, actorName: admin.user.name, action: "User Changed", detail: `${user.username}: ${JSON.stringify(body)}`, ip: req.ip, status: "success" });
    return { ok: true };
  });

  /** For someone who forgot their password. There is no email to send it to, so the administrator passes it on. */
  app.post("/api/admin/users/:id/reset-link", async (req) => {
    const admin = await requireAdmin(ctx, req);
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const [user] = await db.select().from(users).where(eq(users.id, id));
    if (!user) throw notFound("User");
    if (user.role === "admin" && user.id !== admin.user.id) throw badRequest("Administrators have to reset their own password.");
    const url = await createResetLink(ctx, user);
    await ctx.audit.record({ ownerId: admin.user.id, actorName: admin.user.name, action: "Reset Link Created", detail: user.username, ip: req.ip, status: "success" });
    // The person concerned should be able to see this too.
    await ctx.audit.record({ ownerId: user.id, actorName: admin.user.name, action: "Reset Link Created", detail: "By an administrator", ip: req.ip, status: "success" });
    return { url };
  });
}
