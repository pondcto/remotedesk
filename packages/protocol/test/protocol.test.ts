import assert from "node:assert/strict";
import { test } from "node:test";
import {
  commitment, ControllerMessage, decodeChunk, encodeChunk, FULL_PERMISSIONS, formatBytes, formatDeviceId, formatDuration,
  InputMessage, intersectPermissions, MessageJoiner, randomNonce, splitMessage, sdpMatchesFingerprint, securityCode,
} from "../src/index.ts";

const fp = (byte: string) => Array(32).fill(byte).join(":");

test("both sides derive the same code, and swapping a certificate changes it", async () => {
  const input = {
    sessionId: "s", hostFingerprint: fp("AA"), hostNonce: "1".repeat(64),
    controllerFingerprint: fp("BB"), controllerNonce: "2".repeat(64),
  };
  const code = await securityCode(input);
  assert.match(code, /^\d{6}$/);
  assert.equal(await securityCode({ ...input }), code);
  assert.notEqual(await securityCode({ ...input, controllerFingerprint: fp("CC") }), code);
  assert.notEqual(await securityCode({ ...input, sessionId: "other" }), code);
});

test("commitment binds session, fingerprint and nonce", async () => {
  const nonce = randomNonce();
  const c = await commitment("s", fp("AA"), nonce);
  assert.match(c, /^[0-9a-f]{64}$/);
  assert.notEqual(await commitment("s", fp("AB"), nonce), c);
  assert.notEqual(await commitment("s", fp("AA"), randomNonce()), c);
});

test("SDP is accepted only when every fingerprint is the agreed one", () => {
  const line = (v: string) => `a=fingerprint:sha-256 ${v}\r\n`;
  assert.ok(sdpMatchesFingerprint(`v=0\r\n${line(fp("AA"))}m=audio\r\n${line(fp("AA"))}`, fp("AA")));
  assert.ok(!sdpMatchesFingerprint(`${line(fp("AA"))}${line(fp("BB"))}`, fp("AA")));
  assert.ok(!sdpMatchesFingerprint("v=0\r\n", fp("AA")));
  assert.ok(!sdpMatchesFingerprint(`a=fingerprint:sha-1 ${fp("AA")}\r\n`, fp("AA")));
});

test("permissions intersect, and blocking input needs control", () => {
  const p = intersectPermissions(FULL_PERMISSIONS, { ...FULL_PERMISSIONS, control: false, files: false });
  assert.equal(p.files, false);
  assert.equal(p.blockInput, false);
  assert.equal(p.clipboard, true);
});

test("file chunks round-trip with offsets above 4 GB", () => {
  const data = new Uint8Array([1, 2, 3]);
  const out = decodeChunk(encodeChunk(7, 6_000_000_000, data))!;
  assert.equal(out.id, 7);
  assert.equal(out.offset, 6_000_000_000);
  assert.deepEqual([...out.data], [1, 2, 3]);
  assert.equal(decodeChunk(new ArrayBuffer(3)), null);
});

test("input coordinates outside the display are rejected", () => {
  assert.ok(InputMessage.safeParse({ t: "move", x: 0.5, y: 1 }).success);
  assert.ok(!InputMessage.safeParse({ t: "move", x: 1.2, y: 0 }).success);
  assert.ok(!InputMessage.safeParse({ t: "move", x: Number.NaN, y: 0 }).success);
});

test("formatting", () => {
  assert.equal(formatDeviceId("482910331"), "482-910-331");
  assert.equal(formatBytes(2.4 * 1024 ** 3), "2.4 GB");
  assert.equal(formatDuration(1334_000), "22m 14s");
});

test("long messages are split and rejoined, and endless ones refused", () => {
  const json = JSON.stringify({ text: "né+.".repeat(50_000) });
  const parts = splitMessage(json);
  assert.ok(parts.length > 1 && parts.every((p) => new TextEncoder().encode(p).length < 256 * 1024));
  const joiner = new MessageJoiner();
  const out = parts.map((p) => joiner.push(p));
  assert.equal(out.at(-1), json);
  assert.ok(out.slice(0, -1).every((o) => o === null));
  assert.equal(joiner.push("{}"), "{}");
  assert.throws(() => new MessageJoiner(10).push("+" + "x".repeat(20)), /too long/);
});

test("a call without parameters survives JSON", () => {
  const wire = JSON.parse(JSON.stringify({ t: "rpc", id: 1, method: "stats.get", params: undefined }));
  assert.ok(ControllerMessage.safeParse(wire).success);
});
