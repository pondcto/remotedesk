import { createHmac } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { and, eq, gt, inArray, isNull, lt, or, type SQL } from "drizzle-orm";
import { WebSocketServer, type WebSocket } from "ws";
import { ZodError } from "zod";
import {
  ClientToServer, HostToServer, intersectPermissions, type DevicePresence, type IceServer, type Permissions,
  type Requester, type ServerToClient, type ServerToHost,
} from "@remotemorrow/protocol";
import { accessibleDevices, deviceAudience, type Device, type User } from "./access.ts";
import { cookieName, readAuth } from "./auth.ts";
import type { Ctx } from "./context.ts";
import { schema } from "./db/index.ts";
import { Relay } from "./relay.ts";
import { hashToken, randomDigits, randomToken } from "./lib/crypto.ts";
import { AppError, Limiter } from "./lib/http.ts";

const PING_EVERY = 10_000;
const SILENT_AFTER = 30_000;
const PENDING_LIMIT = 10 * 60_000;
/** How long a session outlives a host's lost server connection. The peer-to-peer link may still be up. */
const HOST_GRACE = 60_000;
/** A host that lost its connection may still deliver what it logged. */
const LATE_REPORTS = 7 * 24 * 3_600_000;
export const ACCESS_CODE_TTL = 10 * 60_000;
const PASS_TTL = 30_000;

export interface GuestTicket { id: string; name: string; deviceId: string }

const GUEST_PERMISSIONS: Permissions = { control: true, clipboard: true, files: true, audio: true, system: false, blockInput: false };

interface Socket { ws: WebSocket; ip: string; lastPong: number; latency: number | null; queue: Promise<void> }
interface Agent extends Socket { device: Device }
interface Client extends Socket {
  /** Identity a dropped session can be resumed under. */
  key: string;
  user: User | null;
  guest: GuestTicket | null;
  authSessionId: string | null;
  mfa: boolean;
}
interface Live {
  id: string; deviceId: string; deviceName: string; ownerId: string; userId: string | null; actor: string; ip: string;
  clientKey: string; client: Client | null; authSessionId: string | null; createdAt: number; startedAt: number | null;
  graceTimer?: NodeJS.Timeout;
}

/** Presence, session brokering and signal relay. Holds state in memory, so exactly one instance may run. */
export class Hub {
  #ctx: Ctx;
  #wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  #agents = new Map<string, Agent>();
  #clients = new Set<Client>();
  #live = new Map<string, Live>();
  /** Ended since this process started. Their rows may still say "active" for a moment and must not be picked up again. */
  #ended = new Set<string>();
  /** What each unused pass stands for: the cookie of whoever asked for it. */
  #passes = new Map<string, { kind: "session" | "guest"; cookie: string; expiresAt: number }>();
  #requests = new Limiter(20, 60_000);
  /** Someone who keeps being refused shouldn't be able to keep asking. */
  #refusedGuests = new Limiter(3, 60 * 60_000);
  #timer: NodeJS.Timeout;
  readonly relay: Relay | null;
  #startedAt = Date.now();
  #swept = false;
  #closing = false;
  #background = new Set<Promise<void>>();

  constructor(ctx: Ctx) {
    this.#ctx = ctx;
    this.relay = ctx.config.relay && new Relay(ctx.secrets.relay, (session) => this.#live.has(session), ctx.log);
    this.#timer = setInterval(() => this.#tick(), PING_EVERY);
  }

  attach(server: Server, clientIp: (req: IncomingMessage) => string): void {
    server.on("upgrade", (req, socket, head) => {
      this.#upgrade(req, socket, head, clientIp(req)).catch((err) => {
        this.#ctx.log.error({ err }, "websocket upgrade failed");
        socket.destroy();
      });
    });
  }

  /** Leaves sessions marked active: hosts reconnect and re-announce them, so a restart doesn't cut anyone off. */
  async close(): Promise<void> {
    this.#closing = true;
    clearInterval(this.#timer);
    for (const live of this.#live.values()) clearTimeout(live.graceTimer);
    for (const ws of this.#wss.clients) ws.terminate();
    this.#wss.close();
    this.relay?.close();
    const queues = [...this.#agents.values(), ...this.#clients].map((c) => c.queue);
    await Promise.all([...this.#background, ...queues]);
  }

  /** For work nobody awaits. A failed write is logged rather than taking down every connection. */
  #run(task: Promise<void>): void {
    const tracked: Promise<void> = task.catch((err) => this.#ctx.log.error({ err }, "background task failed")).finally(() => this.#background.delete(tracked));
    this.#background.add(tracked);
  }

  // ---- connections -------------------------------------------------------------------------

  /** Stands in for a cookie on one connection, for a website whose cookies browsers won't send to this server's address. */
  createPass(kind: "session" | "guest", cookie: string): string {
    const pass = randomToken();
    this.#passes.set(pass, { kind, cookie, expiresAt: Date.now() + PASS_TTL });
    return pass;
  }
  #redeemPass(kind: "session" | "guest", pass: string): string | undefined {
    const found = this.#passes.get(pass);
    this.#passes.delete(pass);
    return found?.kind === kind && found.expiresAt > Date.now() ? found.cookie : undefined;
  }

  async #upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, ip: string): Promise<void> {
    const refuse = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    socket.on("error", () => socket.destroy());
    const url = new URL(req.url ?? "/", "http://localhost");
    const { devices, users } = schema;

    if (url.pathname === "/ws/host") {
      const token = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
      const [row] = await this.#ctx.db.select({ device: devices, owner: users }).from(devices)
        .innerJoin(users, eq(users.id, devices.ownerId)).where(eq(devices.tokenHash, hashToken(token)));
      // 401 makes the host forget its pairing, so a disabled account, which can be re-enabled, gets 403.
      if (!row) return void refuse("401 Unauthorized");
      if (row.owner.disabledAt) return void refuse("403 Forbidden");
      return this.#wss.handleUpgrade(req, socket, head, (ws) => this.#run(this.#addAgent(ws, ip, row.device, row.owner)));
    }

    if (url.pathname !== "/ws") return void refuse("404 Not Found");
    // Browsers attach cookies to cross-site sockets, so the origin check is what stops hijacking.
    if (!this.#ctx.config.origins.has(req.headers.origin ?? "")) return void refuse("403 Forbidden");
    const cookies = Object.fromEntries((req.headers.cookie ?? "").split(/;\s*/).map((c) => c.split(/=(.*)/s).slice(0, 2)));

    const pass = url.searchParams.get("pass");

    if (url.searchParams.has("guest")) {
      const raw = cookies[cookieName(this.#ctx, "guest")];
      const guest = this.#ctx.secrets.readTicket<GuestTicket>("guest", pass ? this.#redeemPass("guest", pass) : raw && decodeURIComponent(raw));
      if (!guest) return void refuse("401 Unauthorized");
      return this.#wss.handleUpgrade(req, socket, head, (ws) =>
        this.#run(this.#addClient(ws, ip, { key: `guest:${guest.id}`, user: null, guest, authSessionId: null, mfa: false })));
    }
    const auth = await readAuth(this.#ctx, pass ? this.#redeemPass("session", pass) : cookies[cookieName(this.#ctx, "session")]);
    if (!auth) return void refuse("401 Unauthorized");
    this.#wss.handleUpgrade(req, socket, head, (ws) =>
      this.#run(this.#addClient(ws, ip, { key: `user:${auth.user.id}`, user: auth.user, guest: null, authSessionId: auth.session.id, mfa: auth.session.mfa })));
  }

  /** Runs each socket's messages in order, with a flood limit, and keeps one bad message from killing the process. */
  #listen<S extends Socket>(conn: S, handle: (raw: unknown) => Promise<void> | void, fail: (err: AppError) => void): void {
    let budget = 400;
    const refill = setInterval(() => (budget = 400), 10_000);
    conn.ws.on("pong", (data) => {
      conn.lastPong = Date.now();
      const first = conn.latency === null;
      conn.latency = Math.max(0, Math.round(performance.now() - Number(data.toString())));
      if (first && "device" in conn) this.#run(this.#broadcastPresence((conn as unknown as Agent).device.id));
    });
    conn.ws.on("message", (data, binary) => {
      if (binary || --budget < 0) return conn.ws.close(1008, "Too many messages");
      conn.queue = conn.queue.then(() => handle(JSON.parse(data.toString()))).catch((err) => {
        if (err instanceof AppError) return fail(err);
        if (err instanceof SyntaxError || err instanceof ZodError) {
          this.#ctx.log.warn({ err: err.message }, "bad websocket message");
          return conn.ws.close(1007, "Invalid message");
        }
        // Our own fault, such as a database hiccup. Dropping the connection would only make it worse.
        this.#ctx.log.error({ err }, "handling a websocket message failed");
        fail(new AppError(500, "error", "Something went wrong. Please try again."));
      });
    });
    conn.ws.on("error", () => conn.ws.terminate());
    conn.ws.on("close", () => clearInterval(refill));
    conn.ws.ping(String(performance.now()));
  }

  #socket(ws: WebSocket, ip: string): Socket {
    return { ws, ip, lastPong: Date.now(), latency: null, queue: Promise.resolve() };
  }

  async #addAgent(ws: WebSocket, ip: string, device: Device, owner: User): Promise<void> {
    const agent: Agent = { ...this.#socket(ws, ip), device };
    this.#agents.get(device.id)?.ws.close(4001, "Replaced by a newer connection");
    this.#agents.set(device.id, agent);
    for (const live of this.#live.values()) if (live.deviceId === device.id) clearTimeout(live.graceTimer);

    ws.on("close", () => {
      if (this.#closing || this.#agents.get(device.id) !== agent) return;
      this.#agents.delete(device.id);
      for (const live of this.#live.values()) {
        if (live.deviceId === device.id) {
          live.graceTimer = setTimeout(() => this.#run(this.#finish(live, "The remote computer went offline", { retry: true })), live.startedAt ? HOST_GRACE : 0);
        }
      }
      this.#run(this.#touch(device.id).then(() => this.#broadcastPresence(device.id)));
    });
    this.#listen(agent, (raw) => this.#fromAgent(agent, HostToServer.parse(raw)), (err) => this.#ctx.log.warn({ err: err.message, device: device.id }, "host request refused"));
    this.#toAgent(agent, {
      type: "hello", device: { id: device.id, publicId: device.publicId, name: device.name }, owner: owner.name, policy: owner.policy,
    });
    await this.#touch(device.id);
    await this.#broadcastPresence(device.id);
  }

  async #addClient(ws: WebSocket, ip: string, identity: Pick<Client, "key" | "user" | "guest" | "authSessionId" | "mfa">): Promise<void> {
    const client: Client = { ...this.#socket(ws, ip), ...identity };
    this.#clients.add(client);
    ws.on("close", () => {
      this.#clients.delete(client);
      for (const live of this.#live.values()) if (live.client === client) live.client = null;
      this.#announceClients(client.user?.id);
    });
    this.#listen(client, (raw) => this.#fromClient(client, ClientToServer.parse(raw)),
      (err) => this.#toClient(client, { type: "error", code: err.code, message: err.message }));
    const devices = client.user ? await accessibleDevices(this.#ctx.db, client.user) : [];
    this.#toClient(client, {
      type: "hello", presence: devices.map((d) => this.presence(d.device.id)), onlineClients: this.onlineClients(client.user?.id),
    });
    this.#announceClients(client.user?.id);
  }

  #toAgent(agent: Agent, message: ServerToHost): void {
    if (agent.ws.readyState === agent.ws.OPEN) agent.ws.send(JSON.stringify(message));
  }
  #toClient(client: Client | null, message: ServerToClient): void {
    if (client && client.ws.readyState === client.ws.OPEN) client.ws.send(JSON.stringify(message));
  }

  #tick(): void {
    const now = Date.now();
    for (const conn of [...this.#agents.values(), ...this.#clients]) {
      if (now - conn.lastPong > SILENT_AFTER) conn.ws.terminate();
      else conn.ws.ping(String(performance.now()));
    }
    for (const client of this.#clients) this.#toClient(client, { type: "beat" });
    for (const [pass, { expiresAt }] of this.#passes) if (expiresAt <= now) this.#passes.delete(pass);
    for (const live of this.#live.values()) {
      if (!live.startedAt && now - live.createdAt > PENDING_LIMIT) this.#run(this.#finish(live, "The request expired"));
    }
    if (!this.#swept && now - this.#startedAt > 2 * HOST_GRACE) {
      this.#swept = true;
      this.#run(this.#sweep());
    }
  }

  /** After a restart hosts re-announce running sessions. Whatever nobody claimed has ended. */
  async #sweep(): Promise<void> {
    const { remoteSessions } = schema;
    const open = await this.#ctx.db.select({ id: remoteSessions.id }).from(remoteSessions)
      .where(and(inArray(remoteSessions.status, ["pending", "active"]), lt(remoteSessions.createdAt, new Date(this.#startedAt))));
    const stale = open.map((r) => r.id).filter((id) => !this.#live.has(id));
    if (stale.length) {
      await this.#ctx.db.update(remoteSessions).set({ status: "ended", endedAt: new Date(), endReason: "Server restarted" })
        .where(inArray(remoteSessions.id, stale));
    }
  }

  // ---- presence ----------------------------------------------------------------------------

  isOnline = (deviceId: string) => this.#agents.has(deviceId);
  onlineClients = (userId: string | undefined) => [...this.#clients].filter((c) => c.user && c.user.id === userId).length;
  counts = () => ({ hosts: this.#agents.size, clients: this.#clients.size, sessions: [...this.#live.values()].filter((l) => l.startedAt).length });

  presence(deviceId: string): DevicePresence {
    return {
      deviceId,
      online: this.#agents.has(deviceId),
      latencyMs: this.#agents.get(deviceId)?.latency ?? null,
      activeSessions: [...this.#live.values()].filter((l) => l.deviceId === deviceId && l.startedAt).map((l) => ({ id: l.id, by: l.actor })),
    };
  }

  #toUsers(userIds: Set<string>, message: ServerToClient): void {
    for (const client of this.#clients) if (client.user && userIds.has(client.user.id)) this.#toClient(client, message);
  }
  notifyUser = (userId: string, message: ServerToClient) => this.#toUsers(new Set([userId]), message);

  #announceClients(userId: string | undefined): void {
    if (userId) this.notifyUser(userId, { type: "clients", onlineClients: this.onlineClients(userId) });
  }
  async #broadcastPresence(deviceId: string): Promise<void> {
    this.#toUsers(await deviceAudience(this.#ctx.db, deviceId), { type: "presence", presence: this.presence(deviceId) });
  }
  async devicesChanged(deviceId: string): Promise<void> {
    this.#toUsers(await deviceAudience(this.#ctx.db, deviceId), { type: "devices.changed" });
  }
  async #touch(deviceId: string): Promise<void> {
    await this.#ctx.db.update(schema.devices).set({ lastSeenAt: new Date() }).where(eq(schema.devices.id, deviceId));
  }

  // ---- controller messages -----------------------------------------------------------------

  async #fromClient(client: Client, message: ClientToServer): Promise<void> {
    if (message.type === "session.request") return this.#requestSession(client, message.deviceId);
    const live = this.#live.get(message.sessionId)
      ?? (message.type === "session.resume" && client.user ? await this.#adopt(message.sessionId, eq(schema.remoteSessions.userId, client.user.id)) : undefined);
    if (!live || live.clientKey !== client.key) {
      return this.#toClient(client, { type: "session.ended", sessionId: message.sessionId, reason: "The session is no longer active" });
    }
    if (message.type === "session.resume") live.client = client;
    else if (live.client !== client) return;
    else if (message.type === "session.end") await this.#finish(live, message.reason ?? "Disconnected by the viewer");
    else {
      const agent = this.#agents.get(live.deviceId);
      if (agent) this.#toAgent(agent, { type: "signal", sessionId: live.id, signal: message.signal });
    }
  }

  async #requestSession(client: Client, deviceId: string): Promise<void> {
    this.#requests.consume(client.key);
    const { db } = this.#ctx;
    const target = await this.#authorize(client, deviceId);
    const { device, owner, requester } = target;
    const allowed = intersectPermissions(target.permissions, { ...target.permissions, clipboard: owner.policy.clipboardSync });
    const agent = this.#agents.get(deviceId);
    if (!agent) throw new AppError(409, "offline", `${device.name} is offline.`);
    const [row] = await db.insert(schema.remoteSessions).values({
      ownerId: owner.id, deviceId, deviceName: device.name, userId: client.user?.id ?? null,
      actorName: requester.name, kind: requester.kind, ip: client.ip,
    }).returning();
    const live: Live = {
      id: row!.id, deviceId, deviceName: device.name, ownerId: owner.id, userId: client.user?.id ?? null, actor: requester.name, ip: client.ip,
      clientKey: client.key, client, authSessionId: client.authSessionId, createdAt: Date.now(), startedAt: null,
    };
    this.#live.set(live.id, live);
    const iceServers = this.#iceServers(live.id);
    this.#toClient(client, {
      type: "session.created", sessionId: live.id, allowed, policy: owner.policy, iceServers, requester,
      device: {
        id: device.id, publicId: device.publicId, name: device.name, os: device.os, osVersion: device.osVersion,
        clientVersion: device.clientVersion, localIp: device.localIp, unattended: device.unattended && requester.kind !== "guest", latencyMs: agent.latency,
      },
    });
    this.#toAgent(agent, { type: "session.incoming", sessionId: live.id, requester, allowed, iceServers });
  }

  async #authorize(client: Client, deviceId: string): Promise<{ device: Device; owner: User; permissions: Permissions; requester: Requester }> {
    const { db } = this.#ctx;
    const { devices, users } = schema;
    const load = async () => (await db.select({ device: devices, owner: users }).from(devices)
      .innerJoin(users, eq(users.id, devices.ownerId)).where(eq(devices.id, deviceId)))[0];

    if (client.guest) {
      const row = client.guest.deviceId === deviceId ? await load() : undefined;
      if (!row) throw new AppError(404, "not_found", "Computer not found.");
      if (this.#refusedGuests.blocked(client.key)) throw new AppError(403, "refused", "This request was refused too many times. Ask for a new access code.");
      return { ...row, permissions: GUEST_PERMISSIONS, requester: { name: client.guest.name, username: null, kind: "guest", ip: client.ip } };
    }
    // The socket may be hours old, so read the account again instead of trusting what it connected with.
    const [user] = await db.select().from(users).where(eq(users.id, client.user!.id));
    const access = user && !user.disabledAt ? (await accessibleDevices(db, user, deviceId))[0] : undefined;
    const row = access && (await load());
    if (!user || !access || !row) throw new AppError(404, "not_found", "Computer not found.");
    if (row.owner.policy.strictTwoFactor && !client.mfa) {
      throw new AppError(403, "mfa_required", user.totpEnabledAt
        ? "This computer requires two-factor sign-in. Sign out, then sign in again with your code."
        : "This computer requires two-factor sign-in. Turn on 2FA in Settings, then sign in again.");
    }
    return { ...row, permissions: access.permissions, requester: { name: user.name, username: user.username, kind: access.relation, ip: client.ip } };
  }

  #iceServers(sessionId: string): IceServer[] {
    const { stunUrls, turnUrls, turnSecret, relay } = this.#ctx.config;
    const servers: IceServer[] = stunUrls.length ? [{ urls: stunUrls }] : [];
    if (turnUrls.length && turnSecret) {
      // coturn's time-limited credentials: the username carries its own expiry.
      const username = `${Math.floor(Date.now() / 1000) + 12 * 3600}:${sessionId}`;
      servers.push({ urls: turnUrls, username, credential: createHmac("sha1", turnSecret).update(username).digest("base64") });
    }
    if (relay) servers.push({ urls: `turn:${relay.address}?transport=tcp`, ...this.relay!.credentials(sessionId) });
    return servers;
  }

  // ---- host messages -----------------------------------------------------------------------

  async #fromAgent(agent: Agent, message: HostToServer): Promise<void> {
    const { db, audit, webhooks, secrets } = this.#ctx;
    const deviceId = agent.device.id;
    switch (message.type) {
      case "status": {
        const { info } = message;
        await db.update(schema.devices).set({ ...info, publicIp: agent.ip, lastSeenAt: new Date() }).where(eq(schema.devices.id, deviceId));
        return this.devicesChanged(deviceId);
      }
      case "access-code.create": {
        const code = randomDigits(6);
        const expiresAt = new Date(Date.now() + ACCESS_CODE_TTL);
        const values = { deviceId, codeHash: secrets.codeHash("access", code), expiresAt };
        await db.delete(schema.accessCodes).where(lt(schema.accessCodes.expiresAt, new Date()));
        await db.insert(schema.accessCodes).values(values).onConflictDoUpdate({ target: schema.accessCodes.deviceId, set: values });
        return this.#toAgent(agent, { type: "access-code", code, expiresAt: expiresAt.toISOString() });
      }
      case "access-code.revoke":
        await db.delete(schema.accessCodes).where(eq(schema.accessCodes.deviceId, deviceId));
        return this.#toAgent(agent, { type: "access-code.cleared" });
      case "unpair":
        return this.deleteDevice(deviceId, "This computer", agent.ip);
    }

    const live = this.#live.get(message.sessionId) ?? (message.type === "session.state" ? await this.#adopt(message.sessionId, eq(schema.remoteSessions.deviceId, deviceId)) : undefined);
    if (!live && (message.type === "audit" || message.type === "session.state") && (await this.#afterEnd(deviceId, message))) return;
    if (!live || live.deviceId !== deviceId) {
      if (message.type !== "session.state" || message.state === "active") {
        this.#toAgent(agent, { type: "session.end", sessionId: message.sessionId, reason: "The session is no longer active" });
      }
      return;
    }
    if (message.type === "signal") return this.#toClient(live.client, { type: "signal", sessionId: live.id, signal: message.signal });

    if (message.type === "audit") return this.#recordAudit(message, { ownerId: live.ownerId, deviceName: live.deviceName, actorName: live.actor, ip: live.ip });
    const event = { ownerId: live.ownerId, sessionId: live.id, deviceName: live.deviceName, actorName: live.actor, ip: live.ip };
    const hook = { sessionId: live.id, device: live.deviceName, by: live.actor };
    if (message.state === "ended") return this.#finish(live, message.reason ?? "Session ended", message);
    if (message.state === "denied") {
      if (!live.userId) this.#refusedGuests.add(live.clientKey);
      await db.update(schema.remoteSessions).set({ status: "denied", endReason: message.reason ?? null }).where(eq(schema.remoteSessions.id, live.id));
      await audit.record({ ...event, action: "Connection Denied", detail: message.reason ?? "Declined", status: "denied" });
      return webhooks.emit(live.ownerId, "session.denied", { ...hook, reason: message.reason });
    }
    if (live.startedAt) return;
    live.startedAt = Date.now();
    await db.update(schema.remoteSessions).set({ status: "active", startedAt: new Date(live.startedAt), endReason: null }).where(eq(schema.remoteSessions.id, live.id));
    await audit.record({ ...event, action: "Remote Control Started", detail: message.reason ?? "", status: "success" });
    webhooks.emit(live.ownerId, "session.started", hook);
    await this.#broadcastPresence(deviceId);
  }

  #recordAudit(message: Extract<HostToServer, { type: "audit" }>, who: { ownerId: string; deviceName: string; actorName: string; ip: string }): Promise<void> {
    const titles = {
      remote_control: "Remote Control", terminal: "Terminal Session", file_transfer: "File Transfer", process_ended: "Process Ended",
      system_action: "System Action", session_denied: "Connection Denied",
    };
    return this.#ctx.audit.record({
      ...who, sessionId: message.sessionId, action: titles[message.action], detail: message.detail, durationMs: message.durationMs ?? null,
      status: message.ok ? "completed" : message.action === "session_denied" ? "denied" : "failed",
    });
  }

  /**
   * The host's last words about a session: what was copied, how long the terminal was open, total traffic.
   * They always arrive after the end, and much later if the host was offline then. Returns whether it was one.
   */
  async #afterEnd(deviceId: string, message: Extract<HostToServer, { type: "audit" | "session.state" }>): Promise<boolean> {
    if (message.type === "session.state" && message.state !== "ended") return false;
    const { remoteSessions } = schema;
    const [row] = await this.#ctx.db.select().from(remoteSessions).where(and(
      eq(remoteSessions.id, message.sessionId), eq(remoteSessions.deviceId, deviceId),
      // No end time yet means the end is being written right now: the host heard about it before the database did.
      or(isNull(remoteSessions.endedAt), gt(remoteSessions.endedAt, new Date(Date.now() - LATE_REPORTS))),
    ));
    if (!row) return false;
    // Named one by one: the row's own id and dates must not end up in the log entry.
    if (message.type === "audit") await this.#recordAudit(message, { ownerId: row.ownerId, deviceName: row.deviceName, actorName: row.actorName, ip: row.ip });
    else if (message.bytes) await this.#ctx.db.update(remoteSessions).set({ bytes: Math.round(message.bytes) }).where(eq(remoteSessions.id, row.id));
    return true;
  }

  /** Picks a running session back up after this server restarted, for whichever side returns first. */
  async #adopt(sessionId: string, belongs: SQL): Promise<Live | undefined> {
    if (this.#ended.has(sessionId)) return undefined;
    const { remoteSessions } = schema;
    const [row] = await this.#ctx.db.select().from(remoteSessions)
      .where(and(eq(remoteSessions.id, sessionId), belongs, eq(remoteSessions.status, "active")));
    // Guests can't be recognised across a restart, so theirs isn't resumable, but it still gets tracked and closed.
    if (!row?.deviceId) return undefined;
    const already = this.#live.get(sessionId); // The other side may have arrived during the query.
    if (already) return already;
    const live: Live = {
      id: row.id, deviceId: row.deviceId, deviceName: row.deviceName, ownerId: row.ownerId, userId: row.userId, actor: row.actorName, ip: row.ip,
      clientKey: row.userId ? `user:${row.userId}` : `gone:${row.id}`, client: null, authSessionId: null,
      createdAt: row.createdAt.getTime(), startedAt: row.startedAt?.getTime() ?? Date.now(),
    };
    this.#live.set(live.id, live);
    // If the computer never shows up again, the session ends like any other that lost its host.
    if (!this.#agents.has(live.deviceId)) {
      live.graceTimer = setTimeout(() => this.#run(this.#finish(live, "The remote computer went offline", { retry: true })), HOST_GRACE);
    }
    await this.#broadcastPresence(live.deviceId);
    return live;
  }

  async #finish(live: Live, reason: string, { bytes = 0, retry = false }: { bytes?: number; retry?: boolean } = {}): Promise<void> {
    if (!this.#live.delete(live.id)) return;
    this.#ended.add(live.id);
    setTimeout(() => this.#ended.delete(live.id), 60_000).unref();
    clearTimeout(live.graceTimer);
    this.#toClient(live.client, { type: "session.ended", sessionId: live.id, reason, retry });
    const agent = this.#agents.get(live.deviceId);
    if (agent) this.#toAgent(agent, { type: "session.end", sessionId: live.id, reason });

    const { remoteSessions } = schema;
    const now = Date.now();
    await this.#ctx.db.update(remoteSessions).set({
      endedAt: new Date(now), endReason: reason, ...(bytes ? { bytes: Math.round(bytes) } : {}), ...(live.startedAt ? { status: "ended" as const } : {}),
    }).where(eq(remoteSessions.id, live.id));
    if (live.startedAt) {
      await this.#ctx.audit.setSessionDuration(live.id, now - live.startedAt);
      this.#ctx.webhooks.emit(live.ownerId, "session.ended", {
        sessionId: live.id, device: live.deviceName, by: live.actor, reason, durationMs: now - live.startedAt,
      });
      await this.#broadcastPresence(live.deviceId);
    } else {
      await this.#ctx.db.update(remoteSessions).set({ status: "ended" }).where(and(eq(remoteSessions.id, live.id), eq(remoteSessions.status, "pending")));
    }
  }

  // ---- called by the REST API --------------------------------------------------------------

  async endSessions(match: { deviceId?: string; userId?: string; sessionId?: string }, reason: string): Promise<void> {
    await Promise.all([...this.#live.values()]
      .filter((l) => (!match.deviceId || l.deviceId === match.deviceId) && (!match.userId || l.userId === match.userId) && (!match.sessionId || l.id === match.sessionId))
      .map((l) => this.#finish(l, reason)));
  }

  /** `all` also covers sessions adopted after a restart, whose sign-in is no longer known. */
  async dropAuthSessions(userId: string, ids: Set<string>, all: boolean): Promise<void> {
    await Promise.all([...this.#live.values()]
      .filter((l) => l.userId === userId && (l.authSessionId ? ids.has(l.authSessionId) : all))
      .map((l) => this.#finish(l, "The viewer was signed out")));
    for (const client of this.#clients) if (client.authSessionId && ids.has(client.authSessionId)) client.ws.close(4401, "Signed out");
  }

  policyChanged(userId: string, policy: User["policy"]): void {
    for (const agent of this.#agents.values()) if (agent.device.ownerId === userId) this.#toAgent(agent, { type: "policy", policy });
  }
  disableUnattended(deviceId: string): boolean {
    const agent = this.#agents.get(deviceId);
    if (agent) this.#toAgent(agent, { type: "unattended.disable" });
    return !!agent;
  }

  async deleteDevice(deviceId: string, actor: string, ip: string): Promise<void> {
    const audience = await deviceAudience(this.#ctx.db, deviceId);
    await this.endSessions({ deviceId }, "The computer was removed");
    const [device] = await this.#ctx.db.delete(schema.devices).where(eq(schema.devices.id, deviceId)).returning();
    if (!device) return;
    this.#dropAgent(deviceId);
    this.#toUsers(audience, { type: "devices.changed" });
    await this.#ctx.audit.record({ ownerId: device.ownerId, deviceName: device.name, actorName: actor, action: "Device Removed", detail: device.hostname, ip, status: "success" });
    this.#ctx.webhooks.emit(device.ownerId, "device.removed", { device: device.name });
  }

  #dropAgent(deviceId: string): void {
    const agent = this.#agents.get(deviceId);
    if (!agent) return;
    this.#toAgent(agent, { type: "removed" });
    agent.ws.close(4403, "Removed");
  }

  /** Cuts an account off entirely, both as viewer and as owner of computers. */
  async dropUser(userId: string, options: { removed: boolean }): Promise<void> {
    await this.endSessions({ userId }, "The account was disabled");
    for (const agent of [...this.#agents.values()].filter((a) => a.device.ownerId === userId)) {
      await this.endSessions({ deviceId: agent.device.id }, "The account was disabled");
      if (options.removed) this.#dropAgent(agent.device.id);
      else agent.ws.close(4402, "Account disabled");
    }
    for (const client of this.#clients) if (client.user?.id === userId) client.ws.close(4401, "Signed out");
  }

  async redeemAccessCode(code: string): Promise<{ deviceId: string; deviceName: string } | null> {
    const { accessCodes, devices } = schema;
    const [row] = await this.#ctx.db.delete(accessCodes)
      .where(and(eq(accessCodes.codeHash, this.#ctx.secrets.codeHash("access", code)), gt(accessCodes.expiresAt, new Date()))).returning();
    if (!row) return null;
    const agent = this.#agents.get(row.deviceId);
    if (agent) this.#toAgent(agent, { type: "access-code.cleared" });
    const [device] = await this.#ctx.db.select({ name: devices.name }).from(devices).where(eq(devices.id, row.deviceId));
    return device ? { deviceId: row.deviceId, deviceName: device.name } : null;
  }
}
