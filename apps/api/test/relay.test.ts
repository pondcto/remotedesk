import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { connect, type Socket } from "node:net";
import { after, before, test } from "node:test";
import { decodeMessage, encodeMessage, longTermKey, Relay } from "../src/relay.ts";

const log = { warn() {}, error() {} } as never;
const live = new Set(["one", "two"]);
let relay: Relay, port: number;
before(async () => {
  relay = new Relay("secret", (s) => live.has(s), log);
  port = await new Promise<number>((done) => { const probe = connect(1); probe.on("error", () => done(20_000 + Math.floor(Math.random() * 20_000))); });
  await relay.listen(port, "127.0.0.1");
});
after(() => relay.close());

const COOKIE = 0x2112a442;
const address = (ip: number, p: number) => { const b = Buffer.alloc(8); b[1] = 1; b.writeUInt16BE(p ^ (COOKIE >>> 16), 2); b.writeUInt32BE((ip ^ COOKIE) >>> 0, 4); return b; };
const OURS = 0xc0000201;
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };

/** Speaks just enough TURN to poke at the relay. Real browsers are the other test, in e2e. */
class Client {
  socket: Socket;
  #buffer = Buffer.alloc(0);
  #waiting: ((b: Buffer) => void)[] = [];
  got: Buffer[] = [];
  key: Buffer | undefined;
  #auth: [number, Buffer][] = [];
  constructor() {
    this.socket = connect(port, "127.0.0.1");
    this.socket.on("error", () => {});
    this.socket.on("data", (d: Buffer) => {
      this.#buffer = Buffer.concat([this.#buffer, d]);
      while (this.#buffer.length >= 4) {
        const n = this.#buffer.readUInt16BE(2), size = this.#buffer[0]! >> 6 ? 4 + Math.ceil(n / 4) * 4 : 20 + n;
        if (this.#buffer.length < size) break;
        const m = this.#buffer.subarray(0, size);
        this.#buffer = this.#buffer.subarray(size);
        const next = this.#waiting.shift();
        if (next) next(m);
        else this.got.push(m);
      }
    });
  }
  next(): Promise<Buffer> {
    const have = this.got.shift();
    return have ? Promise.resolve(have) : new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("no answer")), 2000);
      this.#waiting.push((b) => (clearTimeout(t), resolve(b)));
    });
  }
  async ask(method: number, attributes: [number, Buffer][] = []) {
    this.socket.write(encodeMessage(method, randomBytes(12), [...attributes, ...this.#auth], this.key));
    const m = decodeMessage(await this.next())!;
    const e = m.attributes.get(9);
    return { ok: (m.type & 0x110) === 0x100, code: e ? e[2]! * 100 + e[3]! : 0, m };
  }
  /** Signs in the way browsers do: an unsigned try, then again with the challenge. */
  async allocate({ username, credential }: { username: string; credential: string }) {
    const first = await this.ask(3, [[0x19, Buffer.from([17, 0, 0, 0])]]);
    assert.equal(first.code, 401);
    this.key = longTermKey(username, credential);
    this.#auth = [[6, Buffer.from(username)], [0x14, first.m.attributes.get(0x14)!], [0x15, first.m.attributes.get(0x15)!]];
    const res = await this.ask(3, [[0x19, Buffer.from([17, 0, 0, 0])]]);
    const at = res.m.attributes.get(0x16);
    return { ...res, port: at ? at.readUInt16BE(2) ^ (COOKIE >>> 16) : 0 };
  }
  async silent() {
    await new Promise((r) => setTimeout(r, 150));
    return this.got.length === 0;
  }
}

test("passes data between the two sides of a session, in both forms", async () => {
  const [a, b] = [new Client(), new Client()];
  const [pa, pb] = [await a.allocate(relay.credentials("one")), await b.allocate(relay.credentials("one"))];
  assert.ok(pa.ok && pb.ok && pa.port !== pb.port);
  assert.ok((await a.ask(8, [[0x12, address(OURS, pb.port)]])).ok);
  const send = (text: string) => a.socket.write(encodeMessage(0x16, randomBytes(12), [[0x12, address(OURS, pb.port)], [0x13, Buffer.from(text)]]));
  send("too early");
  assert.ok(await b.silent(), "nothing arrives before the receiver has agreed");
  assert.ok((await b.ask(8, [[0x12, address(OURS, pa.port)]])).ok);
  send("hello");
  assert.equal(decodeMessage(await b.next())!.attributes.get(0x13)!.toString(), "hello");
  // Channels carry the same with less overhead. An odd length checks the padding.
  assert.ok((await b.ask(9, [[0x0c, Buffer.from([0x40, 1, 0, 0])], [0x12, address(OURS, pa.port)]])).ok);
  send("12345");
  send("next");
  assert.deepEqual([...(await b.next())], [0x40, 1, 0, 5, ...Buffer.from("12345"), 0, 0, 0]);
  assert.equal((await b.next()).subarray(4).toString(), "next");
  b.socket.write(Buffer.from([0x40, 1, 0, 2, 104, 105, 0, 0]));
  assert.equal(decodeMessage(await a.next())!.attributes.get(0x13)!.toString(), "hi");
  a.socket.destroy();
  b.socket.destroy();
});

test("never reaches another session, or the internet", async () => {
  const [a, other] = [new Client(), new Client()];
  await a.allocate(relay.credentials("one"));
  const target = await other.allocate(relay.credentials("two"));
  await other.ask(8, [[0x12, address(OURS, 5)]]);
  await a.ask(8, [[0x12, address(OURS, target.port)]]);
  a.socket.write(encodeMessage(0x16, randomBytes(12), [[0x12, address(OURS, target.port)], [0x13, Buffer.from("spy")]]));
  assert.ok(await other.silent());
  for (const ip of [0x08080808, 0x7f000001, 0x0a000001, 0xa9fea9fe]) {
    assert.equal((await a.ask(8, [[0x12, address(ip, 80)]])).code, 403);
    assert.equal((await a.ask(9, [[0x0c, Buffer.from([0x40, 9, 0, 0])], [0x12, address(ip, 80)]])).code, 403);
  }
  a.socket.destroy();
  other.socket.destroy();
});

test("refuses made-up, altered, expired and finished sign-ins", async () => {
  const good = relay.credentials("one");
  for (const bad of [
    { ...good, credential: "guess" }, { ...good, username: good.username.replace("one", "two") }, relay.credentials("one", Date.now() - 13 * 3_600_000),
  ]) assert.equal((await new Client().allocate(bad)).code, 401);
  assert.equal((await new Client().allocate(relay.credentials("never existed"))).code, 403);

  const c = new Client();
  await c.allocate(good);
  c.key = Buffer.alloc(16);
  assert.equal((await c.ask(4)).code, 401, "every request is checked, not just the first");
  c.key = longTermKey(good.username, good.credential);
  assert.equal((await c.ask(3, [[0x19, Buffer.from([17, 0, 0, 0])]])).code, 437);
  live.delete("one");
  assert.equal((await c.ask(4)).code, 403, "ends with its session");
  live.add("one");
  assert.ok((await c.ask(4, [[0x0d, u32(0)]])).ok);
  c.socket.destroy();
});

test("limits connections per session and survives garbage", async () => {
  const clients = Array.from({ length: 9 }, () => new Client());
  const results = [];
  for (const c of clients) results.push((await c.allocate(relay.credentials("two"))).code);
  assert.deepEqual(results, [...Array(8).fill(0), 486]);
  clients.forEach((c) => c.socket.destroy());
  for (const junk of [Buffer.from("GET / HTTP/1.1\r\n\r\n"), randomBytes(500), Buffer.from([0, 1, 0, 0, ...Array(16).fill(7)]), Buffer.alloc(200, 255)]) {
    const s = connect(port, "127.0.0.1");
    s.on("error", () => {});
    s.write(junk);
    await new Promise((r) => { s.once("close", r); setTimeout(r, 200); });
    s.destroy();
  }
  assert.ok((await new Client().allocate(relay.credentials("two"))).ok);
});
