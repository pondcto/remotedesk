import { and, count, eq, gt, isNull, or, sum } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { digitsOnly, HostInfo, Permissions } from "@remotemorrow/protocol";
import { accessibleDevices, type DeviceAccess, type User } from "../access.ts";
import { requireAuth } from "../auth.ts";
import type { Ctx } from "../context.ts";
import { schema } from "../db/index.ts";
import { hashToken, randomDigits, randomToken } from "../lib/crypto.ts";
import { AppError, badRequest, Limiter, notFound, parse } from "../lib/http.ts";
import { Username } from "./auth.ts";

const { devices, groups, pairingCodes, shares, users, remoteSessions } = schema;
const Id = z.object({ id: z.uuid() });
const DeviceName = z.string().trim().min(1, "Enter a name.").max(60);
const PAIRING_TTL = 15 * 60_000;

export function deviceRoutes(app: FastifyInstance, ctx: Ctx): void {
  const { db, hub, secrets } = ctx;
  const pairingFailures = new Limiter(500, 10 * 60_000);

  const publicDevice = ({ device: d, relation, permissions, ownerName }: DeviceAccess, groupNames: Map<string, string>) => ({
    id: d.id, publicId: d.publicId, name: d.name, tags: d.tags, hostname: d.hostname, os: d.os, osVersion: d.osVersion, clientVersion: d.clientVersion,
    localIp: d.localIp, unattended: d.unattended, lastSeenAt: d.lastSeenAt, createdAt: d.createdAt, relation, permissions, ownerName,
    ...(relation === "owner" || relation === "admin"
      ? { publicIp: d.publicIp, groupId: d.groupId, group: (d.groupId && groupNames.get(d.groupId)) || null }
      : { publicIp: null, groupId: null, group: null }),
    ...hub.presence(d.id),
  });

  async function ownDevice(user: User, params: unknown) {
    const [device] = await db.select().from(devices).where(and(eq(devices.id, parse(Id, params).id), eq(devices.ownerId, user.id)));
    if (!device) throw notFound("Computer");
    return device;
  }
  async function checkGroup(user: User, groupId: string | null | undefined): Promise<void> {
    if (groupId && !(await db.$count(groups, and(eq(groups.id, groupId), eq(groups.userId, user.id))))) throw badRequest("That group doesn't exist.");
  }

  app.get("/api/devices", async (req) => {
    const { user } = await requireAuth(ctx, req);
    const names = new Map((await db.select().from(groups).where(eq(groups.userId, user.id))).map((g) => [g.id, g.name]));
    return { devices: (await accessibleDevices(db, user)).map((d) => publicDevice(d, names)) };
  });

  app.get("/api/overview", async (req) => {
    const { user } = await requireAuth(ctx, req);
    const own = await accessibleDevices(db, user);
    const latencies = own.map((d) => hub.presence(d.device.id).latencyMs).filter((l) => l !== null);
    const [traffic] = await db.select({ bytes: sum(remoteSessions.bytes).mapWith(Number) }).from(remoteSessions)
      .where(or(eq(remoteSessions.ownerId, user.id), eq(remoteSessions.userId, user.id)));
    return {
      devices: own.length, online: own.filter((d) => hub.isOnline(d.device.id)).length, onlineClients: hub.onlineClients(user.id),
      avgLatencyMs: latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null, bytes: traffic?.bytes ?? 0,
    };
  });

  app.patch("/api/devices/:id", async (req) => {
    const { user } = await requireAuth(ctx, req);
    const device = await ownDevice(user, req.params);
    const change = parse(z.object({
      name: DeviceName.optional(), groupId: z.uuid().nullable().optional(), tags: z.array(z.string().trim().min(1).max(24)).max(10).optional(),
    }).strict(), req.body);
    await checkGroup(user, change.groupId);
    if (Object.keys(change).length) await db.update(devices).set(change).where(eq(devices.id, device.id));
    await hub.devicesChanged(device.id);
    return { ok: true };
  });

  app.delete("/api/devices/:id", async (req) => {
    const { user } = await requireAuth(ctx, req);
    await hub.deleteDevice((await ownDevice(user, req.params)).id, user.name, req.ip);
    return { ok: true };
  });

  /** Only the off direction exists here. Turning unattended access on takes someone at the computer. */
  app.post("/api/devices/:id/disable-unattended", async (req) => {
    const { user } = await requireAuth(ctx, req);
    const device = await ownDevice(user, req.params);
    if (!hub.disableUnattended(device.id)) throw new AppError(409, "offline", "The computer has to be online to change this.");
    await ctx.audit.record({ ownerId: user.id, deviceName: device.name, actorName: user.name, action: "Unattended Access Disabled", detail: "From the website", ip: req.ip, status: "success" });
    return { ok: true };
  });

  // Pairing -------------------------------------------------------------------------------------

  const PairingOptions = z.object({ name: DeviceName.nullable().optional(), groupId: z.uuid().nullable().optional(), unattended: z.boolean().optional() }).strict();

  app.post("/api/pairing", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { user } = await requireAuth(ctx, req);
    const options = parse(PairingOptions, req.body ?? {});
    await checkGroup(user, options.groupId);
    const code = randomDigits(9);
    const expiresAt = new Date(Date.now() + PAIRING_TTL);
    await db.delete(pairingCodes).where(eq(pairingCodes.userId, user.id));
    const [row] = await db.insert(pairingCodes).values({ ...options, userId: user.id, codeHash: secrets.codeHash("pairing", code), expiresAt }).returning();
    return reply.code(201).send({ id: row!.id, code, expiresAt });
  });

  app.patch("/api/pairing/:id", async (req) => {
    const { user } = await requireAuth(ctx, req);
    const change = parse(PairingOptions, req.body);
    await checkGroup(user, change.groupId);
    if (Object.keys(change).length) {
      await db.update(pairingCodes).set(change).where(and(eq(pairingCodes.id, parse(Id, req.params).id), eq(pairingCodes.userId, user.id)));
    }
    return { ok: true };
  });

  /** Called by the host app. The code is the credential, so there is no cookie or origin involved. */
  app.post("/api/host/pair", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const body = parse(z.object({ code: z.string().transform(digitsOnly).pipe(z.string().length(9, "Enter the 9-digit code.")), info: HostInfo }), req.body);
    pairingFailures.check("all");
    const [pairing] = await db.delete(pairingCodes)
      .where(and(eq(pairingCodes.codeHash, secrets.codeHash("pairing", body.code)), gt(pairingCodes.expiresAt, new Date()))).returning();
    const [owner] = pairing ? await db.select().from(users).where(and(eq(users.id, pairing.userId), isNull(users.disabledAt))) : [];
    if (!pairing || !owner) {
      pairingFailures.add("all");
      throw new AppError(404, "bad_code", "That code is wrong or has expired. Get a new one from the website.");
    }
    const token = randomToken();
    const name = pairing.name ?? (owner.name.slice(0, 60) || "My computer");
    let device: typeof devices.$inferSelect | undefined;
    for (let attempt = 0; !device && attempt < 5; attempt++) {
      [device] = await db.insert(devices).values({
        ...body.info, unattended: false, ownerId: owner.id, groupId: pairing.groupId, name, publicIp: req.ip, publicId: randomDigits(9), tokenHash: hashToken(token),
      }).onConflictDoNothing().returning();
    }
    if (!device) throw new Error("could not allocate a device id");
    await ctx.audit.record({ ownerId: owner.id, deviceName: name, actorName: owner.name, action: "Device Paired", detail: `${body.info.hostname} (${body.info.osVersion})`, ip: req.ip, status: "success" });
    ctx.webhooks.emit(owner.id, "device.paired", { device: name, os: body.info.os });
    hub.notifyUser(owner.id, { type: "paired", pairingId: pairing.id, deviceId: device.id, name });
    return reply.code(201).send({ token, deviceId: device.id, publicId: device.publicId, name, owner: owner.name, setUpUnattended: pairing.unattended });
  });

  // Groups --------------------------------------------------------------------------------------

  const GroupBody = z.object({ name: z.string().trim().min(1, "Enter a name.").max(40) });

  app.get("/api/groups", async (req) => {
    const { user } = await requireAuth(ctx, req);
    const rows = await db.select({ id: groups.id, name: groups.name, devices: count(devices.id) }).from(groups)
      .leftJoin(devices, eq(devices.groupId, groups.id)).where(eq(groups.userId, user.id)).groupBy(groups.id).orderBy(groups.name);
    return { groups: rows };
  });
  app.post("/api/groups", async (req, reply) => {
    const { user } = await requireAuth(ctx, req);
    const [group] = await db.insert(groups).values({ ...parse(GroupBody, req.body), userId: user.id }).onConflictDoNothing().returning();
    if (!group) throw badRequest("You already have a group with that name.");
    return reply.code(201).send({ group: { id: group.id, name: group.name, devices: 0 } });
  });
  app.delete("/api/groups/:id", async (req) => {
    const { user } = await requireAuth(ctx, req);
    await db.delete(groups).where(and(eq(groups.id, parse(Id, req.params).id), eq(groups.userId, user.id)));
    return { ok: true };
  });

  // Sharing -------------------------------------------------------------------------------------

  app.get("/api/shares", async (req) => {
    const { user } = await requireAuth(ctx, req);
    const rows = await db.select({ id: shares.id, username: users.username, name: users.name, permissions: shares.permissions, createdAt: shares.createdAt, deviceId: devices.id, deviceName: devices.name })
      .from(shares).innerJoin(devices, eq(devices.id, shares.deviceId)).innerJoin(users, eq(users.id, shares.userId))
      .where(eq(devices.ownerId, user.id)).orderBy(users.username, devices.name);
    return { shares: rows };
  });

  app.post("/api/shares", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { user } = await requireAuth(ctx, req);
    const body = parse(z.object({ deviceId: z.uuid(), username: Username, permissions: Permissions }), req.body);
    if (body.username === user.username) throw badRequest("You already have access to your own computers.");
    let device: typeof devices.$inferSelect;
    if (user.role === "admin") {
      const [d] = await db.select().from(devices).where(eq(devices.id, body.deviceId));
      if (!d) throw notFound("Computer");
      device = d;
    } else {
      device = await ownDevice(user, { id: body.deviceId });
    }
    const [person] = await db.select().from(users).where(and(eq(users.username, body.username), isNull(users.disabledAt)));
    if (!person) throw new AppError(404, "no_such_user", "Nobody has that username. Ask them to sign up first, then share again.");
    await db.insert(shares).values({ deviceId: device.id, userId: person.id, permissions: body.permissions })
      .onConflictDoUpdate({ target: [shares.deviceId, shares.userId], set: { permissions: body.permissions } });
    await hub.devicesChanged(device.id);
    await ctx.audit.record({ ownerId: user.id, deviceName: device.name, actorName: user.name, action: "Access Shared", detail: `With ${person.username}`, ip: req.ip, status: "success" });
    return reply.code(201).send({ ok: true });
  });

  app.delete("/api/shares/:id", async (req) => {
    const { user } = await requireAuth(ctx, req);
    const { id } = parse(Id, req.params);
    const [share] = await db.select({ userId: shares.userId, username: users.username, deviceId: shares.deviceId, deviceName: devices.name }).from(shares)
      .innerJoin(devices, eq(devices.id, shares.deviceId)).innerJoin(users, eq(users.id, shares.userId)).where(and(eq(shares.id, id), eq(devices.ownerId, user.id)));
    if (!share) throw notFound("Share");
    await hub.devicesChanged(share.deviceId);
    await db.delete(shares).where(eq(shares.id, id));
    await hub.endSessions({ deviceId: share.deviceId, userId: share.userId }, "Access was removed");
    hub.notifyUser(share.userId, { type: "devices.changed" });
    await ctx.audit.record({ ownerId: user.id, deviceName: share.deviceName, actorName: user.name, action: "Access Removed", detail: `From ${share.username}`, ip: req.ip, status: "success" });
    return { ok: true };
  });
}
