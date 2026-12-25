import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_POLICY, FULL_PERMISSIONS, VIEW_ONLY, type Permissions, type Policy, type Requester } from "@remotemorrow/protocol";
import { decide, hashPin, Lockout, validPin, type Approval, type Failures } from "../src/gate.ts";

const owner: Requester = { name: "D", username: "david", kind: "owner", ip: "1.1.1.1" };
const admin: Requester = { name: "A", username: "alice", kind: "admin", ip: "1.1.1.1" };
const shared: Requester = { name: "S", username: "sam", kind: "shared", ip: "1.1.1.1" };
const guest: Requester = { name: "G", username: null, kind: "guest", ip: "1.1.1.1" };
const PIN = "482915";
const hash = await hashPin(PIN);
const memoryLockout = (record: Failures = {}) => new Lockout(() => record, () => {});

function rig(options: { policy?: Partial<Policy>; answer?: Approval["result"]; narrowed?: Permissions; pinHash?: string | null; paused?: boolean } = {}) {
  const calls: string[] = [];
  const deps = {
    policy: () => ({ ...DEFAULT_POLICY, ...options.policy }), pinHash: () => (options.pinHash === undefined ? hash : options.pinHash), paused: () => !!options.paused,
    lockout: memoryLockout(), lockScreen: () => void calls.push("lock"),
    ask: async (permissions: Permissions) => {
      calls.push("ask");
      return { result: options.answer ?? "timeout", permissions: options.narrowed ?? permissions } as Approval;
    },
  };
  const go = (pin?: string, requester = shared, wanted = FULL_PERMISSIONS, allowed = FULL_PERMISSIONS) => decide(deps, { requester, allowed, wanted, pin }, () => calls.push("pending"));
  return { go, calls };
}

test("the right PIN gets in without asking", async () => {
  const r = rig();
  assert.deepEqual(await r.go(PIN), { ok: true, permissions: FULL_PERMISSIONS, how: "PIN" });
  assert.deepEqual(r.calls, []);
});

test("no PIN, or a PIN where unattended access is off, always asks", async () => {
  for (const [r, pin] of [[rig(), undefined], [rig({ pinHash: null }), PIN]] as const) {
    const d = await r.go(pin);
    assert.equal(d.ok, false);
    assert.deepEqual(r.calls, ["pending", "ask"]);
  }
  assert.equal((await rig({ answer: "allow" }).go()).ok, true);
});

test("silence never lets anyone in without a PIN, whatever the policy says", async () => {
  for (const noResponseAction of ["reject", "allow_with_pin", "lock"] as const) {
    for (const requireLocalApproval of [true, false]) {
      assert.equal((await rig({ policy: { noResponseAction, requireLocalApproval } }).go()).ok, false);
      assert.equal((await rig({ policy: { noResponseAction, requireLocalApproval } }).go(PIN, guest)).ok, false, "a guest's PIN is ignored");
    }
  }
});

test("required approval applies on top of the PIN", async () => {
  const strict = { requireLocalApproval: true } as const;
  assert.equal((await rig({ policy: { ...strict, noResponseAction: "reject" } }).go(PIN)).ok, false);
  assert.equal((await rig({ policy: { ...strict, noResponseAction: "allow_with_pin" } }).go(PIN)).ok, true);
  assert.equal((await rig({ policy: { ...strict, noResponseAction: "allow_with_pin" }, answer: "deny" }).go(PIN)).ok, false, "a refusal beats the PIN");
  const lock = rig({ policy: { ...strict, noResponseAction: "lock" } });
  assert.equal((await lock.go(PIN)).ok, false);
  assert.ok(lock.calls.includes("lock"));
});

test("wrong PINs lock out, even for the right one, but asking still works", async () => {
  const r = rig({ answer: "allow" });
  for (let i = 0; i < 5; i++) assert.equal(((await r.go("111222")) as { reason: string }).reason, "bad_pin");
  assert.equal(((await r.go(PIN)) as { reason: string }).reason, "locked_out");
  assert.equal((await r.go()).ok, true);
});

test("lockouts grow, and many accounts share one limit", () => {
  const l = memoryLockout();
  for (let i = 0; i < 10; i++) l.fail("a", 0);
  assert.equal(l.lockedUntil("a", 0), 30 * 60_000);
  assert.equal(l.lockedUntil("b", 0), null);
  for (let i = 0; i < 20; i++) l.fail(`user${i}`, 0);
  assert.ok(l.lockedUntil("b", 0));
});

test("permissions are the least of share, request and local choice", async () => {
  const narrowed = { ...FULL_PERMISSIONS, files: false };
  const d = await rig({ answer: "allow", narrowed }).go(undefined, shared, { ...FULL_PERMISSIONS, audio: false }, { ...FULL_PERMISSIONS, system: false });
  assert.deepEqual(d.ok && d.permissions, { ...FULL_PERMISSIONS, files: false, audio: false, system: false });
  const view = await rig().go(PIN, shared, FULL_PERMISSIONS, VIEW_ONLY);
  assert.deepEqual(view.ok && view.permissions, VIEW_ONLY);
});

test("the owner's permissions are the least of share and request", async () => {
  const d = await rig().go(undefined, owner, { ...FULL_PERMISSIONS, audio: false }, { ...FULL_PERMISSIONS, system: false });
  assert.deepEqual(d.ok && d.permissions, { ...FULL_PERMISSIONS, audio: false, system: false });
});

test("the owner gets in without a PIN or prompt", async () => {
  const r = rig({ pinHash: null });
  assert.deepEqual(await r.go(undefined, owner), { ok: true, permissions: FULL_PERMISSIONS, how: "Owner" });
  assert.deepEqual(r.calls, []);
});

test("the owner is still blocked when paused", async () => {
  assert.equal((await rig({ paused: true }).go(undefined, owner)).ok, false);
});

test("an admin gets in without a PIN or prompt", async () => {
  const r = rig({ pinHash: null });
  assert.deepEqual(await r.go(undefined, admin), { ok: true, permissions: FULL_PERMISSIONS, how: "Owner" });
  assert.deepEqual(r.calls, []);
});

test("an admin is still blocked when paused", async () => {
  assert.equal((await rig({ paused: true }).go(undefined, admin)).ok, false);
});

test("autoApprove grants access to non-owners without PIN or prompt", async () => {
  const r = rig({ policy: { autoApprove: true }, pinHash: null });
  assert.deepEqual(await r.go(undefined, shared), { ok: true, permissions: FULL_PERMISSIONS, how: "Approved at the computer" });
  assert.deepEqual(r.calls, []);
});

test("autoApprove is still blocked when paused", async () => {
  const r = rig({ policy: { autoApprove: true }, paused: true });
  assert.equal((await r.go()).ok, false);
});

test("paused refuses everyone; weak PINs are refused", async () => {
  assert.equal((await rig({ paused: true, answer: "allow" }).go(PIN)).ok, false);
  for (const weak of ["12345", "111111", "123456", "987654", "abcdef"]) assert.equal(validPin(weak), false, weak);
  assert.ok(validPin(PIN));
});

test("a new PIN clears old lockouts", () => {
  let record: Failures = {};
  const l = new Lockout(() => record, () => {});
  for (let i = 0; i < 5; i++) l.fail("a");
  assert.ok(l.lockedUntil("a"));
  record = {}; // What setting a PIN does to the saved record.
  assert.equal(l.lockedUntil("a"), null);
  for (let i = 0; i < 5; i++) l.fail("a");
  assert.equal(record.a?.count, 5, "new failures land in the new record");
});
