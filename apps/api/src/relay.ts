import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";
import type { FastifyBaseLogger } from "fastify";

/**
 * A TURN relay (RFC 8656) reduced to one job: passing packets between the two computers of one session, over TCP.
 *
 * An ordinary relay opens UDP ports and sends to any address it's told to. This one has no way to reach the internet at
 * all: the addresses it hands out exist only in its own table, and lead only to the other side of the same session.
 * So it works on hosting without UDP, and can't be used as a way into other networks. What passes through is encrypted
 * between the two computers.
 */
const COOKIE = 0x2112a442;
const REALM = "remotemorrow";
/** From a range reserved for documentation, so it can never belong to a real computer. */
const ADDRESS = 0xc0000201; // 192.0.2.1
const LIFETIME = 600;
const PERMISSION_MS = 5 * 60_000;
const CREDENTIAL_SECONDS = 12 * 3600;
const LOGIN_WITHIN = 10_000;
/** A receiver this far behind loses packets, as on any congested network. Queueing them would only add delay. */
const MAX_QUEUED = 512 * 1024;
const PER_SESSION = 8;
const MAX_CONNECTIONS = 4000;

const Method = { binding: 0x001, allocate: 0x003, refresh: 0x004, send: 0x016, data: 0x017, permission: 0x008, channel: 0x009 } as const;
const Attribute = {
  username: 0x0006, integrity: 0x0008, error: 0x0009, channel: 0x000c, lifetime: 0x000d, peer: 0x0012, data: 0x0013,
  realm: 0x0014, nonce: 0x0015, relayed: 0x0016, transport: 0x0019, mapped: 0x0020,
} as const;
const SUCCESS = 0x100, ERROR = 0x110;
const REASONS: Record<number, string> = { 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 437: "Allocation Mismatch", 438: "Stale Nonce", 442: "Unsupported Transport Protocol", 486: "Allocation Quota Reached" };

interface Allocation { port: number; session: string; socket: Socket; username: string; key: Buffer; until: number; permittedUntil: number; channels: Map<number, number>; channelOf: Map<number, number> }
interface Connection { socket: Socket; rest: Buffer; nonce: string; allocation: Allocation | null }
interface Message { type: number; id: Buffer; attributes: Map<number, Buffer>; raw: Buffer; integrityAt: number }

const sameBytes = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);
const number32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };

function encodeAddress(address: number, port: number): Buffer {
  const b = Buffer.alloc(8);
  b[1] = 1; // IPv4
  b.writeUInt16BE(port ^ (COOKIE >>> 16), 2);
  b.writeUInt32BE((address ^ COOKIE) >>> 0, 4);
  return b;
}
function decodeAddress(b: Buffer | undefined): { address: number; port: number } | null {
  if (b?.length !== 8 || b[1] !== 1) return null;
  return { port: b.readUInt16BE(2) ^ (COOKIE >>> 16), address: (b.readUInt32BE(4) ^ COOKIE) >>> 0 };
}

export function encodeMessage(type: number, id: Buffer, attributes: [number, Buffer][], key?: Buffer): Buffer {
  const parts = attributes.map(([kind, value]) => {
    const part = Buffer.alloc(4 + Math.ceil(value.length / 4) * 4);
    part.writeUInt16BE(kind, 0);
    part.writeUInt16BE(value.length, 2);
    value.copy(part, 4);
    return part;
  });
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(20);
  header.writeUInt16BE(type, 0);
  header.writeUInt16BE(body.length + (key ? 24 : 0), 2);
  header.writeUInt32BE(COOKIE, 4);
  id.copy(header, 8);
  if (!key) return Buffer.concat([header, body]);
  const signed = Buffer.concat([header, body]);
  const integrity = Buffer.alloc(24);
  integrity.writeUInt16BE(Attribute.integrity, 0);
  integrity.writeUInt16BE(20, 2);
  createHmac("sha1", key).update(signed).digest().copy(integrity, 4);
  return Buffer.concat([signed, integrity]);
}

export function decodeMessage(raw: Buffer): Message | null {
  if (raw.length < 20 || raw.readUInt32BE(4) !== COOKIE) return null;
  const attributes = new Map<number, Buffer>();
  let integrityAt = -1;
  for (let at = 20; at + 4 <= raw.length;) {
    const kind = raw.readUInt16BE(at), length = raw.readUInt16BE(at + 2);
    if (at + 4 + length > raw.length) return null;
    // Whatever follows the signature isn't covered by it, so it isn't read.
    if (integrityAt < 0 && !attributes.has(kind)) attributes.set(kind, raw.subarray(at + 4, at + 4 + length));
    if (kind === Attribute.integrity && integrityAt < 0) integrityAt = at;
    at += 4 + Math.ceil(length / 4) * 4;
  }
  return { type: raw.readUInt16BE(0), id: raw.subarray(8, 20), attributes, raw, integrityAt };
}

export const longTermKey = (username: string, password: string) => createHash("md5").update(`${username}:${REALM}:${password}`).digest();

export class Relay {
  #secret: string;
  #isLive: (session: string) => boolean;
  #log: FastifyBaseLogger;
  #server: Server;
  #connections = new Set<Connection>();
  #allocations = new Map<number, Allocation>();
  #sweeper: NodeJS.Timeout;

  constructor(secret: string, isLive: (session: string) => boolean, log: FastifyBaseLogger) {
    this.#secret = secret;
    this.#isLive = isLive;
    this.#log = log;
    this.#server = createServer((socket) => this.#connect(socket));
    this.#sweeper = setInterval(() => this.#sweep(), 30_000).unref();
  }

  listen(port: number, host: string): Promise<void> {
    return new Promise((resolve, reject) => this.#server.once("error", reject).listen(port, host, () => {
      this.#server.off("error", reject).on("error", (err) => this.#log.error({ err }, "relay failed"));
      resolve();
    }));
  }
  close(): void {
    clearInterval(this.#sweeper);
    for (const c of this.#connections) c.socket.destroy();
    this.#server.close();
  }

  /** What one session's two computers use to sign in here. The username carries its own expiry. */
  credentials(session: string, now = Date.now()): { username: string; credential: string } {
    const username = `${Math.floor(now / 1000) + CREDENTIAL_SECONDS}:${session}`;
    return { username, credential: this.#password(username) };
  }
  #password(username: string): string {
    return createHmac("sha256", this.#secret).update(username).digest("base64url");
  }

  // ---- connections -------------------------------------------------------------------------

  #connect(socket: Socket): void {
    if (this.#connections.size >= MAX_CONNECTIONS) return void socket.destroy();
    const connection: Connection = { socket, rest: Buffer.alloc(0), nonce: randomBytes(16).toString("hex"), allocation: null };
    this.#connections.add(connection);
    socket.setNoDelay(true);
    const login = setTimeout(() => { if (!connection.allocation) socket.destroy(); }, LOGIN_WITHIN);
    socket.on("data", (data: Buffer) => {
      try {
        this.#read(connection, data);
      } catch (err) {
        this.#log.warn({ err: (err as Error).message }, "bad relay message");
        socket.destroy();
      }
    });
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      clearTimeout(login);
      this.#connections.delete(connection);
      this.#release(connection);
    });
  }

  /** Cuts the stream into messages. The first two bits tell STUN messages from relayed data. */
  #read(c: Connection, data: Buffer): void {
    let buffer = c.rest.length ? Buffer.concat([c.rest, data]) : data;
    while (buffer.length >= 4) {
      const kind = buffer[0]! >> 6, length = buffer.readUInt16BE(2);
      if (kind > 1) throw new Error("neither STUN nor channel data");
      const size = kind === 0 ? 20 + length : 4 + Math.ceil(length / 4) * 4;
      if (buffer.length < size) break;
      if (kind === 0) this.#message(c, buffer.subarray(0, size));
      else if (c.allocation) {
        const peer = c.allocation.channels.get(buffer.readUInt16BE(0));
        if (peer !== undefined) this.#deliver(c.allocation, peer, buffer.subarray(4, 4 + length));
      }
      buffer = buffer.subarray(size);
    }
    c.rest = Buffer.from(buffer); // A copy, so that a few leftover bytes don't keep a large block in memory.
  }

  #release(c: Connection): void {
    if (c.allocation) this.#allocations.delete(c.allocation.port);
    c.allocation = null;
  }
  #sweep(): void {
    const now = Date.now();
    for (const a of this.#allocations.values()) if (a.until < now || !this.#isLive(a.session)) a.socket.destroy();
  }

  // ---- requests ----------------------------------------------------------------------------

  #message(c: Connection, raw: Buffer): void {
    const m = decodeMessage(raw);
    if (!m) throw new Error("not a STUN message");
    const reply = (kind: number, attributes: [number, Buffer][], key?: Buffer) => void c.socket.write(encodeMessage(m.type | kind, m.id, attributes, key));
    const refuse = (code: number, extra: [number, Buffer][] = []) =>
      reply(ERROR, [[Attribute.error, Buffer.concat([Buffer.from([0, 0, Math.floor(code / 100), code % 100]), Buffer.from(REASONS[code]!)])], ...extra]);

    if (m.type === Method.send) {
      const peer = decodeAddress(m.attributes.get(Attribute.peer)), data = m.attributes.get(Attribute.data);
      if (c.allocation && peer?.address === ADDRESS && data) this.#deliver(c.allocation, peer.port, data);
      return;
    }
    if (m.type === Method.binding) return reply(SUCCESS, [[Attribute.mapped, encodeAddress(0, 0)]]);
    if (![Method.allocate, Method.refresh, Method.permission, Method.channel].includes(m.type as 3)) return refuse(400);

    const challenge: [number, Buffer][] = [[Attribute.realm, Buffer.from(REALM)], [Attribute.nonce, Buffer.from(c.nonce)]];
    const username = m.attributes.get(Attribute.username)?.toString("utf8");
    if (m.integrityAt < 0 || !username) return refuse(401, challenge);
    if (m.attributes.get(Attribute.nonce)?.toString() !== c.nonce) return refuse(438, challenge);
    const key = longTermKey(username, this.#password(username));
    const [expires, session] = username.split(":");
    if (!this.#signed(m, key) || !session || !(Number(expires) * 1000 > Date.now())) return refuse(401, challenge);
    const a = c.allocation;
    if (a && a.username !== username) return refuse(437);

    if (m.type === Method.allocate) {
      if (a) return refuse(437);
      if (m.attributes.get(Attribute.transport)?.[0] !== 17) return refuse(442);
      if (!this.#isLive(session)) return refuse(403);
      if ([...this.#allocations.values()].filter((x) => x.session === session).length >= PER_SESSION) return refuse(486);
      let port: number;
      do port = randomInt(1024, 65536); while (this.#allocations.has(port));
      c.allocation = { port, session, socket: c.socket, username, key, until: Date.now() + LIFETIME * 1000, permittedUntil: 0, channels: new Map(), channelOf: new Map() };
      this.#allocations.set(port, c.allocation);
      return reply(SUCCESS, [[Attribute.relayed, encodeAddress(ADDRESS, port)], [Attribute.mapped, encodeAddress(ADDRESS, port)], [Attribute.lifetime, number32(LIFETIME)]], key);
    }
    if (!a) return refuse(437);
    if (m.type === Method.refresh) {
      const asked = m.attributes.get(Attribute.lifetime);
      const end = asked?.length === 4 && asked.readUInt32BE() === 0;
      if (!end && !this.#isLive(session)) return refuse(403);
      if (end) this.#release(c);
      else a.until = Date.now() + LIFETIME * 1000;
      return reply(SUCCESS, [[Attribute.lifetime, number32(end ? 0 : LIFETIME)]], key);
    }
    // Any address but our own would mean the internet, which this relay doesn't reach. Saying so lets browsers move on at once.
    const peer = decodeAddress(m.attributes.get(Attribute.peer));
    if (peer?.address !== ADDRESS) return refuse(403);
    if (m.type === Method.channel) {
      const channel = m.attributes.get(Attribute.channel)?.readUInt16BE() ?? 0;
      const bound = a.channels.get(channel) ?? peer.port;
      if (channel < 0x4000 || channel > 0x7fff || bound !== peer.port || (a.channelOf.get(peer.port) ?? channel) !== channel) return refuse(400);
      a.channels.set(channel, peer.port);
      a.channelOf.set(peer.port, channel);
    }
    a.permittedUntil = Date.now() + PERMISSION_MS;
    return reply(SUCCESS, [], key);
  }

  #signed(m: Message, key: Buffer): boolean {
    // Signed as if the message ended right after the signature.
    const covered = Buffer.from(m.raw.subarray(0, m.integrityAt));
    covered.writeUInt16BE(m.integrityAt - 20 + 24, 2);
    return sameBytes(m.attributes.get(Attribute.integrity)!, createHmac("sha1", key).update(covered).digest());
  }

  #deliver(from: Allocation, port: number, data: Buffer): void {
    const to = this.#allocations.get(port), now = Date.now();
    if (!to || to.session !== from.session || to.permittedUntil < now || from.permittedUntil < now) return;
    if (to.socket.writableLength > MAX_QUEUED) return;
    const channel = to.channelOf.get(from.port);
    if (channel === undefined) {
      return void to.socket.write(encodeMessage(Method.data, randomBytes(12), [[Attribute.peer, encodeAddress(ADDRESS, from.port)], [Attribute.data, data]]));
    }
    const out = Buffer.alloc(4 + Math.ceil(data.length / 4) * 4);
    out.writeUInt16BE(channel, 0);
    out.writeUInt16BE(data.length, 2);
    data.copy(out, 4);
    to.socket.write(out);
  }
}
