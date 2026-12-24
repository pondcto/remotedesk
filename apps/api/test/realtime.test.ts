import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { FULL_PERMISSIONS, VIEW_ONLY } from "@remotemorrow/protocol";
import { Browser, hostSocket, INFO, ORIGIN, Peer, startServer, type TestServer } from "./helpers.ts";

let server: TestServer;
before(async () => { server = await startServer(); });
after(() => server.app.close());

const commit = { kind: "commit", commit: "a".repeat(64) } as const;
let n = 0;
const newUser = (name?: string) => new Browser(server).signup(`user${++n}`, name);

async function online(user: Browser) {
  const device = await user.pair();
  const host = await hostSocket(server, device.token);
  await host.next("hello");
  return { device, host };
}

test("pair, connect, relay, audit, disconnect", async () => {
  const user = await newUser();
  const viewer = await user.socket();
  assert.equal((await viewer.next("hello")).onlineClients, 1);
  const device = await user.pair({ name: "Workstation-Main", unattended: true });
  assert.equal(device.setUpUnattended, true);
  assert.equal((await viewer.next("paired")).pairingId, device.pairingId);

  viewer.send({ type: "session.request", deviceId: device.deviceId });
  assert.equal((await viewer.next("error")).code, "offline");

  const host = await hostSocket(server, device.token);
  assert.equal((await host.next("hello")).device.name, "Workstation-Main");
  await viewer.next("presence", (m) => m.presence.online);
  host.send({ type: "status", info: INFO });
  await viewer.next("devices.changed");

  viewer.send({ type: "session.request", deviceId: device.deviceId });
  const created = await viewer.next("session.created");
  const incoming = await host.next("session.incoming");
  assert.equal(incoming.sessionId, created.sessionId);
  assert.equal(incoming.requester.kind, "owner");
  assert.deepEqual(incoming.allowed, FULL_PERMISSIONS);
  assert.match(created.iceServers[1].username, /^\d+:/);

  const { sessionId } = created;
  host.send({ type: "signal", sessionId, signal: commit });
  assert.deepEqual((await viewer.next("signal")).signal, commit);
  viewer.send({ type: "signal", sessionId, signal: { kind: "ice", candidate: null } });
  assert.equal((await host.next("signal")).signal.kind, "ice");

  host.send({ type: "session.state", sessionId, state: "active" });
  await viewer.next("presence", (m) => m.presence.activeSessions.length === 1);
  host.send({ type: "audit", sessionId, action: "file_transfer", detail: "3 items", durationMs: 1000, ok: true });
  host.send({ type: "session.state", sessionId, state: "ended", reason: "done", bytes: 5000 });
  assert.equal((await viewer.next("session.ended")).reason, "done");

  const { events } = await user.ok("GET", "/api/audit");
  const started = events.find((e: any) => e.action === "Remote Control Started");
  assert.equal(started.status, "success");
  assert.ok(started.durationMs >= 0);
  assert.ok(events.some((e: any) => e.action === "File Transfer" && e.detail === "3 items"));
  const overview = await user.ok("GET", "/api/overview");
  assert.deepEqual([overview.devices, overview.online, overview.bytes], [1, 1, 5000]);
  assert.match((await user.call("GET", "/api/audit/export?format=csv")).text, /"Remote Control Started"/);
  assert.match((await user.call("GET", "/api/audit/export?format=pdf")).text, /^%PDF/);
});

test("what the host logs after the viewer hangs up is kept, but only from that host", async () => {
  const user = await newUser();
  const { device, host } = await online(user);
  const other = await online(user);
  const viewer = await user.socket();
  viewer.send({ type: "session.request", deviceId: device.deviceId });
  const { sessionId } = await viewer.next("session.created");
  host.send({ type: "session.state", sessionId, state: "active" });
  await viewer.next("presence", (m) => m.presence.activeSessions.length === 1);
  // At the same moment, as happens for real: the host hears "bye" from the viewer directly.
  viewer.send({ type: "session.end", sessionId });
  host.send({ type: "audit", sessionId, action: "file_transfer", detail: "1 item: a.txt", durationMs: 5, ok: true });
  host.send({ type: "audit", sessionId, action: "terminal", detail: "powershell.exe", durationMs: 5, ok: true });
  host.send({ type: "session.state", sessionId, state: "ended", bytes: 777 });
  await host.next("session.end");
  other.host.send({ type: "audit", sessionId, action: "terminal", detail: "forged", ok: true });
  await other.host.next("session.end");
  const { events } = await user.ok("GET", "/api/audit");
  assert.deepEqual(events.slice(0, 3).map((e: any) => e.action), ["Terminal Session", "File Transfer", "Remote Control Started"], "each logged once, in order");
  assert.equal(events[0].detail, "powershell.exe");
  assert.equal((await user.ok("GET", "/api/overview")).bytes, 777);
});

test("strangers can't see, reach or interfere with a computer", async () => {
  const owner = await newUser();
  const stranger = await newUser("Mallory");
  const { device, host } = await online(owner);
  const viewer = await owner.socket();
  const intruder = await stranger.socket();
  assert.deepEqual((await stranger.ok("GET", "/api/devices")).devices, []);
  intruder.send({ type: "session.request", deviceId: device.deviceId });
  assert.equal((await intruder.next("error")).code, "not_found");
  for (const [method, path, body] of [
    ["PATCH", `/api/devices/${device.deviceId}`, { name: "x" }], ["DELETE", `/api/devices/${device.deviceId}`, undefined],
    ["POST", "/api/shares", { deviceId: device.deviceId, username: "mallory", permissions: FULL_PERMISSIONS }],
    ["POST", `/api/devices/${device.deviceId}/disable-unattended`, undefined],
  ] as const) assert.equal((await stranger.call(method, path, body)).status, 404, path);

  viewer.send({ type: "session.request", deviceId: device.deviceId });
  const { sessionId } = await viewer.next("session.created");
  await host.next("session.incoming");
  intruder.send({ type: "signal", sessionId, signal: commit });
  intruder.send({ type: "session.resume", sessionId });
  await intruder.next("session.ended");
  // Another of the server's hosts can't speak for this session either.
  const other = await online(stranger);
  other.host.send({ type: "session.state", sessionId, state: "ended" });
  other.host.send({ type: "signal", sessionId, signal: commit });
  await other.host.next("session.end");
  viewer.send({ type: "signal", sessionId, signal: commit });
  await host.next("signal");
  assert.ok(!viewer.seen.some((m) => m.type === "signal" || m.type === "session.ended"));
});

test("sharing goes to an account, keeps its limits, and ends at once when removed", async () => {
  const owner = await newUser();
  const { device, host } = await online(owner);
  const username = `friend${++n}`;
  const share = (to: string) => owner.call("POST", "/api/shares", { deviceId: device.deviceId, username: to, permissions: { ...VIEW_ONLY, clipboard: true } });
  assert.equal((await share(username)).body.error.code, "no_such_user", "a name can't be reserved for whoever takes it later");
  const grantee = await new Browser(server).signup(username, "Friend");
  assert.deepEqual((await grantee.ok("GET", "/api/devices")).devices, []);
  assert.equal((await share(username.toUpperCase())).status, 201);
  const [shared] = (await grantee.ok("GET", "/api/devices")).devices;
  assert.equal(shared.relation, "shared");
  assert.equal(shared.publicIp, null);

  await owner.ok("PATCH", "/api/policy", { clipboardSync: false });
  assert.equal((await host.next("policy")).policy.clipboardSync, false);
  const friend = await grantee.socket();
  friend.send({ type: "session.request", deviceId: device.deviceId });
  await friend.next("session.created");
  const incoming = await host.next("session.incoming");
  assert.deepEqual(incoming.allowed, VIEW_ONLY, "the owner's policy narrows the share");
  host.send({ type: "session.state", sessionId: incoming.sessionId, state: "active" });
  const [listed] = (await owner.ok("GET", "/api/shares")).shares;
  assert.deepEqual([listed.username, listed.name], [username, "Friend"]);
  await owner.ok("DELETE", `/api/shares/${listed.id}`);
  assert.equal((await friend.next("session.ended")).reason, "Access was removed");
  await host.next("session.end");
});

test("strict 2FA blocks viewers who signed in with a password only", async () => {
  const owner = await newUser();
  const { device, host } = await online(owner);
  await owner.enable2fa();
  await owner.ok("PATCH", "/api/policy", { strictTwoFactor: true });
  const friend = await newUser();
  const { username } = (await friend.ok("GET", "/api/auth/me")).user;
  await owner.ok("POST", "/api/shares", { deviceId: device.deviceId, username, permissions: FULL_PERMISSIONS });
  const friendSocket = await friend.socket();
  friendSocket.send({ type: "session.request", deviceId: device.deviceId });
  assert.equal((await friendSocket.next("error")).code, "mfa_required");
  const ownerSocket = await owner.socket();
  ownerSocket.send({ type: "session.request", deviceId: device.deviceId });
  await ownerSocket.next("session.created");
  await host.next("session.incoming");
});

test("signing out ends that sign-in's remote session", async () => {
  const user = await newUser();
  const { device, host } = await online(user);
  const viewer = await user.socket();
  viewer.send({ type: "session.request", deviceId: device.deviceId });
  const { sessionId } = await viewer.next("session.created");
  host.send({ type: "session.state", sessionId, state: "active" });
  await viewer.next("presence", (m) => m.presence.activeSessions.length === 1);
  await user.ok("POST", "/api/auth/logout");
  assert.equal(await viewer.closed, 4401);
  await host.next("session.end", (m) => m.sessionId === sessionId);
});

test("quick connect: single-use code, one computer, never system access", async () => {
  const owner = await newUser();
  const { device, host } = await online(owner);
  const second = await online(owner);
  host.send({ type: "access-code.create" });
  const { code } = await host.next("access-code");
  assert.match(code, /^\d{6}$/);
  const guest = new Browser(server);
  const wrong = code === "000000" ? "000001" : "000000";
  assert.equal((await guest.call("POST", "/api/quick-connect", { code: wrong, name: "Help Desk" })).status, 404);
  await guest.ok("POST", "/api/quick-connect", { code: `${code.slice(0, 3)} ${code.slice(3)}`, name: "Help Desk" });
  await host.next("access-code.cleared");
  assert.equal((await guest.call("POST", "/api/quick-connect", { code, name: "Again" })).status, 404);
  await assert.rejects(guest.socket(), /refused 401/, "a guest ticket isn't a sign-in");
  const { pass } = await guest.ok("POST", "/api/socket-pass", { guest: true });
  const withPass = await Peer.open(`ws://127.0.0.1:${server.port}/ws?guest=1&pass=${pass}`, { origin: ORIGIN });
  await withPass.next("hello");
  withPass.ws.close();
  const socket = await guest.socket("/ws?guest=1");
  socket.send({ type: "session.request", deviceId: second.device.deviceId });
  assert.equal((await socket.next("error")).code, "not_found");
  socket.send({ type: "session.request", deviceId: device.deviceId });
  const created = await socket.next("session.created");
  assert.equal(created.device.unattended, false, "guests always need approval at the computer");
  const incoming = await host.next("session.incoming");
  assert.equal(incoming.requester.kind, "guest");
  assert.equal(incoming.allowed.system, false);

  let last = incoming;
  for (let i = 0; i < 3; i++) {
    host.send({ type: "session.state", sessionId: last.sessionId, state: "denied", reason: "Declined" });
    if (i === 2) break;
    socket.send({ type: "session.request", deviceId: device.deviceId });
    last = await host.next("session.incoming");
  }
  await new Promise((r) => setTimeout(r, 100));
  socket.send({ type: "session.request", deviceId: device.deviceId });
  assert.equal((await socket.next("error")).code, "refused", "three refusals end the ticket");
});

test("a host reconnecting keeps its session; removal revokes its token", async () => {
  const user = await newUser();
  const { device, host } = await online(user);
  const viewer = await user.socket();
  viewer.send({ type: "session.request", deviceId: device.deviceId });
  const { sessionId } = await viewer.next("session.created");
  host.send({ type: "session.state", sessionId, state: "active" });
  await viewer.next("presence", (m) => m.presence.activeSessions.length === 1);
  host.ws.terminate();
  await viewer.next("presence", (m) => !m.presence.online);
  const back = await hostSocket(server, device.token);
  back.send({ type: "session.state", sessionId, state: "active" });
  back.send({ type: "signal", sessionId, signal: commit });
  await viewer.next("signal");

  await user.ok("DELETE", `/api/devices/${device.deviceId}`);
  await back.next("removed");
  assert.equal(await back.closed, 4403);
  await assert.rejects(hostSocket(server, device.token), /refused 401/);
});

test("malformed messages close the socket without hurting the server", async () => {
  const user = await newUser();
  const viewer = await user.socket();
  viewer.send({ type: "session.request", deviceId: "not-a-uuid" });
  assert.equal(await viewer.closed, 1007);
  await user.ok("GET", "/api/health");
});

test("a session survives a server restart", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join((await import("node:os")).tmpdir(), "rm-db-"));
  const env = { DATA_DIR: join(dir, "db"), APP_SECRET: "s".repeat(32) };
  const first = await startServer(env);
  const user = await new Browser(first).signup("restart");
  const device = await user.pair();
  const host = await hostSocket(first, device.token);
  const viewer = await user.socket();
  viewer.send({ type: "session.request", deviceId: device.deviceId });
  const { sessionId } = await viewer.next("session.created");
  host.send({ type: "session.state", sessionId, state: "active" });
  await viewer.next("presence", (m) => m.presence.activeSessions.length === 1);
  await first.app.close();

  const second = await startServer(env);
  try {
    // The viewer gets there first, and must not lose the session for it.
    const again = new Browser(second);
    again.cookies = user.cookies;
    const viewer2 = await again.socket();
    viewer2.send({ type: "session.resume", sessionId });
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(!viewer2.seen.some((m) => m.type === "session.ended"));
    const stranger = await (await new Browser(second).signup("nosy")).socket();
    stranger.send({ type: "session.resume", sessionId });
    await stranger.next("session.ended");
    const back = await hostSocket(second, device.token);
    back.send({ type: "session.state", sessionId, state: "active" });
    await new Promise((r) => setTimeout(r, 100));
    back.send({ type: "signal", sessionId, signal: commit });
    await viewer2.next("signal");
    back.send({ type: "session.state", sessionId, state: "ended", bytes: 10 });
    await viewer2.next("session.ended");
  } finally {
    await second.app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
