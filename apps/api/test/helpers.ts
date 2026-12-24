import assert from "node:assert/strict";
import { once } from "node:events";
import WebSocket from "ws";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { currentStep, totpAt } from "../src/lib/totp.ts";

export const ORIGIN = "https://remotemorrow.test";
export const INFO = { hostname: "WS-1", os: "windows", osVersion: "Windows 11 Pro", clientVersion: "1.0.0", localIp: "192.168.1.5", unattended: true } as const;

export async function startServer(env: Record<string, string> = {}) {
  const { app, ctx } = await buildApp(loadConfig({
    NODE_ENV: "test", DATA_DIR: "memory://", PUBLIC_URL: ORIGIN, LOG_LEVEL: "silent", 
    TURN_URLS: "turn:turn.example.com:3478", TURN_SECRET: "turn-secret", TRUST_PROXY: "true", ...env,
  }));
  await app.listen({ host: "127.0.0.1", port: 0 });
  const { port } = app.server.address() as { port: number };
  return { app, ctx, port, base: `http://127.0.0.1:${port}` };
}
export type TestServer = Awaited<ReturnType<typeof startServer>>;

let addresses = 0;
const nextAddress = () => `198.51.${(++addresses >> 8) & 255}.${addresses & 255}`;

export class Browser {
  cookies = new Map<string, string>();
  /** Each browser has its own address, as rate limits count by address. */
  ip = nextAddress();
  #server: TestServer;
  constructor(server: TestServer) {
    this.#server = server;
  }
  get cookie() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(this.#server.base + path, {
      method,
      headers: { cookie: this.cookie, origin: ORIGIN, "x-forwarded-for": this.ip, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const line of res.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line)!;
      if (value) this.cookies.set(name!, value);
      else this.cookies.delete(name!);
    }
    const text = await res.text();
    const json = res.headers.get("content-type")?.includes("json");
    // eslint-disable-next-line
    return { status: res.status, headers: res.headers, text, body: (json ? JSON.parse(text) : null) as any };
  }
  async ok(method: string, path: string, body?: unknown) {
    const res = await this.call(method, path, body);
    assert.ok(res.status < 300, `${method} ${path} -> ${res.status} ${res.text}`);
    return res.body;
  }
  async signup(username: string, name = "David Miller") {
    await this.ok("POST", "/api/auth/signup", { username, name, password: "correct horse battery" });
    return this;
  }
  async enable2fa(): Promise<{ secret: string; recoveryCodes: string[] }> {
    const { secret } = await this.ok("POST", "/api/account/2fa/setup", { password: "correct horse battery" });
    const { recoveryCodes } = await this.ok("POST", "/api/account/2fa/enable", { code: totpAt(secret, currentStep()) });
    return { secret, recoveryCodes };
  }
  socket(path = "/ws") {
    return Peer.open(`ws://127.0.0.1:${this.#server.port}${path}`, { cookie: this.cookie, origin: ORIGIN });
  }
  async pair(options: object = {}, info: object = INFO) {
    const { code, id } = await this.ok("POST", "/api/pairing", options);
    const res = await new Browser(this.#server).call("POST", "/api/host/pair", { code, info });
    assert.equal(res.status, 201, res.text);
    return { ...res.body, pairingId: id } as { token: string; deviceId: string; publicId: string; name: string; setUpUnattended: boolean; pairingId: string };
  }
}

export const hostSocket = (server: TestServer, token: string) =>
  Peer.open(`ws://127.0.0.1:${server.port}/ws/host`, { authorization: `Bearer ${token}` });

/** A WebSocket that remembers messages, so tests can wait for one without racing its arrival. */
export class Peer {
  ws: WebSocket;
  seen: any[] = [];
  closed: Promise<number>;
  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on("message", (d) => this.seen.push(JSON.parse(d.toString())));
    this.closed = once(ws, "close").then(([code]) => code as number);
  }
  static async open(url: string, headers: Record<string, string>): Promise<Peer> {
    const peer = new Peer(new WebSocket(url, { headers }));
    await new Promise<void>((resolve, reject) => {
      peer.ws.once("open", resolve);
      peer.ws.once("unexpected-response", (_req, res) => reject(new Error(`refused ${res.statusCode}`)));
      peer.ws.once("error", reject);
    });
    return peer;
  }
  send(message: object) {
    this.ws.send(JSON.stringify(message));
  }
  async next(type: string, match: (m: any) => boolean = () => true): Promise<any> {
    for (let i = 0; i < 300; i++) {
      const index = this.seen.findIndex((m) => m.type === type && match(m));
      if (index >= 0) return this.seen.splice(index, 1)[0];
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`no "${type}" message; saw ${JSON.stringify(this.seen)}`);
  }
}
