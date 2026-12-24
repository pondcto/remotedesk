import { createHmac } from "node:crypto";
import { lookup as dnsLookup } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { and, eq } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import { schema, type Db } from "./db/index.ts";
import type { Secrets } from "./lib/crypto.ts";

export type WebhookEvent = "session.started" | "session.ended" | "session.denied" | "device.paired" | "device.removed" | "test";

/** Everything that isn't the public internet. Webhook URLs come from users and must not reach our own network. */
const blocked = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(net, bits, "ipv4");
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
// Inside 2000::/3 but able to wrap or stand in for other addresses.
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) blocked.addSubnet(net, bits, "ipv6");

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, "ipv4");
  if (family === 6) return publicV6.check(address, "ipv6") && !blocked.check(address, "ipv6");
  return false;
}

/** Validates the address actually connected to, so DNS can't change between a check and the request. */
const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "", 4);
    const list = addresses as unknown as { address: string; family: number }[];
    if (!list.length || !list.every((a) => isPublicAddress(a.address))) {
      return callback(new Error("Webhook address is not public"), "", 4);
    }
    if (options.all) (callback as unknown as (e: null, a: typeof list) => void)(null, list);
    else callback(null, list[0]!.address, list[0]!.family);
  });
};

export function checkWebhookUrl(raw: string): string | null {
  const url = URL.parse(raw);
  if (!url || url.protocol !== "https:") return "Use an https:// URL.";
  if (url.username || url.password) return "The URL can't contain a username or password.";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !isPublicAddress(host)) return "The URL must point to a public address.";
  return null;
}

export function deliver(url: string, body: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const invalid = checkWebhookUrl(url);
    if (invalid) return reject(new Error(invalid));
    const req = request(url, {
      method: "POST", lookup: publicOnlyLookup, signal: AbortSignal.timeout(10_000),
      headers: { ...headers, "content-type": "application/json", "content-length": Buffer.byteLength(body), "user-agent": "RemoteMorrow-Webhooks" },
    }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end(body);
  });
}

export class Webhooks {
  #db: Db;
  #secrets: Secrets;
  #log: FastifyBaseLogger;
  constructor(db: Db, secrets: Secrets, log: FastifyBaseLogger) {
    this.#db = db;
    this.#secrets = secrets;
    this.#log = log;
  }

  /** Fire and forget: a slow receiver never delays a session. */
  emit(userId: string, event: WebhookEvent, data: object): void {
    void this.#emit(userId, event, data).catch((err) => this.#log.error({ err }, "webhook dispatch failed"));
  }

  async #emit(userId: string, event: WebhookEvent, data: object) {
    const hooks = await this.#db.select().from(schema.webhooks)
      .where(and(eq(schema.webhooks.userId, userId), eq(schema.webhooks.active, true)));
    await Promise.all(hooks.map((hook) => this.send(hook, event, data)));
  }

  async send(hook: typeof schema.webhooks.$inferSelect, event: WebhookEvent, data: object, attempts = 3): Promise<string> {
    const body = JSON.stringify({ event, createdAt: new Date().toISOString(), data });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", this.#secrets.decrypt(hook.secret)).update(`${timestamp}.${body}`).digest("hex");
    let status = "";
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const code = await deliver(hook.url, body, {
          "x-remotemorrow-event": event, "x-remotemorrow-timestamp": timestamp, "x-remotemorrow-signature": `sha256=${signature}`,
        });
        status = `HTTP ${code}`;
        if (code >= 200 && code < 300) break;
      } catch (err) {
        status = (err as Error).message.slice(0, 200);
      }
      if (attempt < attempts) await new Promise((r) => setTimeout(r, attempt * 5000).unref());
    }
    await this.#db.update(schema.webhooks).set({ lastStatus: status, lastDeliveryAt: new Date() }).where(eq(schema.webhooks.id, hook.id));
    return status;
  }
}
