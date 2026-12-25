import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { build } from "esbuild";
import { decodeChunk, encodeChunk, type HostMessage, type TerminalOutput } from "@remotemorrow/protocol";
import { FrameReader, frame, jsonFrame } from "../src/frames.ts";
import { DirectScreen, screenReader, type Pixels, type PointerNews } from "../src/native/direct-screen.ts";
import { ServiceInput } from "../src/native/service-input.ts";
import { WorkerTools } from "../src/worker-tools.ts";

const exe = join(import.meta.dirname, "../../service/dist/RemoteMorrow.Service.exe");
const skip = existsSync(exe) ? false : "build apps/service first";
let dir: string, worker: string;
before(async () => {
  dir = mkdtempSync(join(import.meta.dirname, "../.test-")); // Inside the package, where node-pty can be found.
  worker = join(dir, "worker.cjs");
  await build({ entryPoints: [join(import.meta.dirname, "../src/worker.ts")], outfile: worker, bundle: true, platform: "node", format: "cjs", external: ["koffi", "node-pty", "systeminformation"], logLevel: "error" });
});
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const until = async (what: string, check: () => unknown, ms = 12_000) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`no ${what}`);
};

test("frames survive being cut anywhere, and absurd lengths are refused", () => {
  const seen: string[] = [];
  const reader = new FrameReader((kind, p) => seen.push(`${kind}:${p.toString()}`));
  const all = Buffer.concat([jsonFrame({ a: 1 }), frame(1, Buffer.from("bytes")), frame(0, Buffer.alloc(0))]);
  for (const byte of all) reader.push(Buffer.from([byte]));
  reader.push(all);
  assert.deepEqual(seen, ['0:{"a":1}', "1:bytes", "0:", '0:{"a":1}', "1:bytes", "0:"]);
  assert.throws(() => reader.push(Buffer.from([255, 255, 255, 255, 0])), /too long/);
});

function rig(command: string[]) {
  const sent: HostMessage[] = [], frames: ArrayBuffer[] = [], finished: string[] = [], terminal: TerminalOutput[] = [];
  const tools = new WorkerTools({ send: (m) => sent.push(m), frame: (f) => frames.push(f), finished: (n) => finished.push(n), terminal: (m) => terminal.push(m) }, command);
  return { tools, sent, frames, finished, terminal, screen: () => terminal.map((m) => (m.t === "data" ? m.data : "")).join("") };
}
const asUser = () => [exe, "run-as-user", "--", process.execPath, worker];

test("files, terminal and errors through the user process", { skip, timeout: 40_000 }, async () => {
  const r = rig(asUser());
  const data = Uint8Array.from({ length: 300_000 }, (_, i) => i % 253);
  await r.tools.call("file.upload", { id: 1, dir, name: "ü 東京.bin", size: data.length, overwrite: false });
  for (let o = 0; o < data.length; o += 60_000) r.tools.chunk(encodeChunk(1, o, data.subarray(o, o + 60_000)));
  await until("saved file", () => r.sent.some((m) => m.t === "file.saved"));
  assert.ok(readFileSync(join(dir, "ü 東京.bin")).equals(Buffer.from(data)));
  assert.deepEqual(await r.tools.call("file.download", { id: 2, path: join(dir, "ü 東京.bin") }), { size: data.length, name: "ü 東京.bin" });
  await until("whole download", () => r.sent.some((m) => m.t === "file.done"));
  assert.ok(Buffer.concat(r.frames.map((f) => decodeChunk(f)!.data)).equals(Buffer.from(data)));
  assert.deepEqual(r.finished, ["ü 東京.bin", "ü 東京.bin"]);
  await assert.rejects(r.tools.call("fs.list", { path: "relative" }), /full path/);
  await r.tools.call("terminal.open", { cols: 90, rows: 20 });
  r.tools.terminal({ t: "data", data: "echo ('sum '+(40+2))\r" });
  await until("terminal output", () => /sum 42/.test(r.screen()));
  await r.tools.close();
});

test("deleting goes to the recycle bin with the path passed safely", { skip, timeout: 30_000 }, async () => {
  const r = rig(asUser());
  const odd = join(dir, "it's $(1) `odd`.txt");
  writeFileSync(odd, "x");
  await r.tools.call("fs.delete", { path: odd });
  assert.equal(existsSync(odd), false);
  await r.tools.close();
});

test("a dying user process fails its work, and the next call starts a new one", { timeout: 20_000 }, async () => {
  const script = join(dir, "dies.cjs");
  writeFileSync(script, "process.stdin.once('data',()=>process.exit(+process.argv[2]))");
  const nobody = rig([process.execPath, script, "3"]);
  await assert.rejects(nobody.tools.call("fs.places", undefined), /Nobody is signed in/);
  const r = rig([process.execPath, script, "1"]);
  await assert.rejects(r.tools.call("terminal.open", { cols: 80, rows: 24 }), /signed out/);
  assert.deepEqual(r.terminal, [{ t: "exit", code: 1 }]);
  await assert.rejects(r.tools.call("file.download", { id: 9, path: "x" }), /signed out/);
});

test("the input helper types, and reports the desktop", { skip, timeout: 15_000 }, async () => {
  const koffi = (await import("koffi")).default;
  const GetAsyncKeyState = koffi.load("user32.dll").func("int16 __stdcall GetAsyncKeyState(int key)");
  const f23 = () => (GetAsyncKeyState(0x86) & 0x8000) !== 0; // A key nothing listens to.
  let desktop = "";
  const input = new ServiceInput(exe, (name) => (desktop = name));
  try {
    await until("desktop name", () => desktop);
    assert.equal(desktop, "Default");
    input.key("F23", true);
    await until("key down", f23);
    input.key("F23", false);
    await until("key up", () => !f23());
  } finally {
    input.close(); // Its helper would keep a failed run going for ever.
  }
});

test("pictures and pointer news survive being cut anywhere", () => {
  const header = (...n: number[]) => Buffer.from(Uint32Array.from(n).buffer);
  const news = Buffer.from('{"x":3,"y":4,"css":"text"}');
  const all = Buffer.concat([header(4, 6, 2, 2, 1), Buffer.from([...Array(12).keys()]), header(0, news.length, 0, 0, 0), news]);
  const pictures: Pixels[] = [], pointer: PointerNews[] = [];
  const read = screenReader({ pixels: (p) => pictures.push(p), pointer: (n) => pointer.push(n) });
  for (const byte of all) read(Buffer.from([byte]));
  read(all);
  assert.equal(pictures.length, 2);
  assert.deepEqual({ ...pictures[0], data: [...new Uint8Array(pictures[0]!.data)] }, { width: 4, height: 6, y: 2, rows: 2, last: true, data: [...Array(12).keys()] });
  assert.deepEqual(pointer, [{ x: 3, y: 4, css: "text" }, { x: 3, y: 4, css: "text" }]);
});

test("the capture helper sends the whole screen first, and tells about the pointer", { skip, timeout: 20_000 }, async () => {
  const koffi = (await import("koffi")).default;
  const user32 = koffi.load("user32.dll");
  user32.func("bool __stdcall SetProcessDpiAwarenessContext(intptr context)")(-4); // Physical pixels, as the helper uses.
  const metric = user32.func("int __stdcall GetSystemMetrics(int index)");
  const [width, height] = [metric(0), metric(1)] as [number, number];
  const pictures: Omit<Pixels, "data">[] = [], news: PointerNews[] = [];
  let failed = false;
  const screen = new DirectScreen(exe, { x: 0, y: 0, width, height }, 60, {
    pixels: ({ data, ...p }) => {
      assert.equal(data.byteLength, (p.width * p.rows * 3) / 2);
      pictures.push(p);
    },
    pointer: (n) => news.push(n), failed: () => (failed = true),
  });
  try {
    await until("a picture", () => pictures.length);
    assert.deepEqual(pictures[0], { width: width & ~1, height: height & ~1, y: 0, rows: height & ~1, last: true });
    await until("the pointer", () => news.length);
    assert.ok("css" in news[0]! || "image" in news[0]!, "its shape comes with the first news");
    assert.equal(failed, false);
  } finally {
    screen.stop();
  }
});

test("a capture helper that never works is given up", { timeout: 15_000 }, async () => {
  let failed = 0;
  new DirectScreen(process.execPath, { x: 0, y: 0, width: 10, height: 10 }, 60, { pixels() {}, pointer() {}, failed: () => failed++ });
  await until("it to be given up", () => failed);
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(failed, 1);
});

test("the supervisor restarts a crashed host app and closes it politely", { skip, timeout: 30_000 }, async () => {
  const log = join(dir, "host.log"), script = join(dir, "host.cjs");
  writeFileSync(script, `
    const { appendFileSync, existsSync, writeFileSync } = require("node:fs");
    const say = (t) => appendFileSync(${JSON.stringify(log)}, t + "\\n");
    const pipe = process.argv.find((a) => a.startsWith("--service=")).slice(10);
    say("start " + process.argv.includes("--server=https://example.com"));
    if (!existsSync(${JSON.stringify(join(dir, "crashed"))})) { writeFileSync(${JSON.stringify(join(dir, "crashed"))}, ""); process.exit(5); }
    require("node:net").connect("\\\\\\\\.\\\\pipe\\\\" + pipe).on("connect", () => say("connected")).on("data", (d) => { say("told to " + String(d).trim()); process.exit(0); });`);
  appendFileSync(log, "");
  const supervisor = spawn(exe, ["console", process.execPath, script, "--server=https://example.com"], { stdio: ["pipe", "ignore", "pipe"] });
  let notes = "";
  supervisor.stderr.on("data", (d) => (notes += d));
  await until("second start", () => readFileSync(log, "utf8").includes("connected"));
  assert.match(notes, /ended by itself with code 5/);
  supervisor.stdin.end();
  await new Promise((r) => supervisor.once("close", r));
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["start true", "start true", "connected", "told to quit"]);
  assert.match(notes, /Host app closed/);
});

test("killing the supervisor takes the host app with it", { skip, timeout: 20_000 }, async () => {
  const pidFile = join(dir, "pid"), script = join(dir, "stays.cjs");
  writeFileSync(script, `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`);
  const supervisor = spawn(exe, ["console", process.execPath, script], { stdio: ["pipe", "ignore", "ignore"] });
  await until("host app", () => existsSync(pidFile) && readFileSync(pidFile, "utf8"));
  const pid = Number(readFileSync(pidFile, "utf8"));
  spawnSync("taskkill", ["/pid", String(supervisor.pid), "/f"]);
  await until("host app to end", () => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  });
});
