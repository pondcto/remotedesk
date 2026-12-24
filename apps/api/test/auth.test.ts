import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Browser, ORIGIN, Peer, startServer, type TestServer } from "./helpers.ts";
import { eq } from "drizzle-orm";
import { schema } from "../src/db/index.ts";
import { currentStep, totpAt, verifyTotp } from "../src/lib/totp.ts";

let server: TestServer;
/** The first to sign up, and so the administrator. */
let boss: Browser;
before(async () => {
  server = await startServer();
  boss = await new Browser(server).signup("boss", "Boss");
});
after(() => server.app.close());
const PASSWORD = "correct horse battery";

test("TOTP matches the RFC 6238 vectors, allows drift, and refuses replays", () => {
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  assert.equal(totpAt(secret, Math.floor(59 / 30)), "287082");
  assert.equal(totpAt(secret, Math.floor(1111111109 / 30)), "081804");
  const now = 1111111109_000;
  const step = currentStep(now);
  assert.equal(verifyTotp(secret, "081804", 0, now), step);
  assert.equal(verifyTotp(secret, "081804", 0, now + 30_000), step);
  assert.equal(verifyTotp(secret, "081804", 0, now + 90_000), null);
  assert.equal(verifyTotp(secret, "081804", step, now), null);
});

test("sign up, sign out, sign in", async () => {
  const b = await new Browser(server).signup("Ann.B", "Ann");
  assert.equal((await b.ok("GET", "/api/auth/me")).user.username, "ann.b");
  assert.equal((await b.call("POST", "/api/auth/signup", { username: "ANN.b", name: "x", password: PASSWORD })).status, 409, "capitals don't make another name");
  for (const username of ["ab", "a b", "ann@example.com", "-ann", "änn", "a".repeat(33), "ann\u200b"]) {
    assert.equal((await b.call("POST", "/api/auth/signup", { username, name: "x", password: PASSWORD })).status, 400, username);
  }

  const old = b.cookie;
  await b.ok("POST", "/api/auth/logout");
  const replay = await b.call("GET", "/api/auth/me", undefined, { cookie: old });
  assert.equal(replay.body.user, null, "a signed-out cookie stops working on the server");
  assert.equal((await b.call("POST", "/api/auth/login", { username: "ann.b", password: "nope" })).status, 401);
  await b.ok("POST", "/api/auth/login", { username: " Ann.B ", password: PASSWORD, remember: true });
  assert.equal((await b.ok("GET", "/api/auth/me")).user.name, "Ann");
});

test("changes from another origin are refused", async () => {
  const b = await new Browser(server).signup("csrf");
  assert.equal((await b.call("PATCH", "/api/account", { name: "Evil" }, { origin: "https://evil.test" })).status, 403);
  await assert.rejects(async () => {
    await Peer.open(`ws://127.0.0.1:${server.port}/ws`, { cookie: b.cookie, origin: "https://evil.test" });
  }, /refused 403/);
});

test("a pass opens one socket in place of the cookie", async (t) => {
  const open = (query: string, origin = ORIGIN) => Peer.open(`ws://127.0.0.1:${server.port}/ws${query}`, { origin });
  const b = await new Browser(server).signup("pass");
  const create = async () => (await b.ok("POST", "/api/socket-pass", { guest: false })).pass as string;

  const stale = await create();
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now + 31_000);
  await assert.rejects(open(`?pass=${stale}`), /refused 401/, "it expires");
  clock.mock.restore();

  const pass = await create();
  const socket = await open(`?pass=${pass}`);
  await socket.next("hello");
  await assert.rejects(open(`?pass=${pass}`), /refused 401/, "it works once");
  await assert.rejects(open("?pass=made-up"), /refused 401/);
  await assert.rejects(open(`?guest=1&pass=${await create()}`), /refused 401/, "a sign-in isn't a guest");
  await assert.rejects(open(`?pass=${await create()}`, "https://evil.test"), /refused 403/, "only the website may use it");

  assert.equal((await new Browser(server).call("POST", "/api/socket-pass", { guest: false })).status, 401);
  assert.equal((await b.call("POST", "/api/socket-pass", { guest: true })).status, 401, "a sign-in gets no guest pass");
  assert.equal((await b.call("POST", "/api/socket-pass", { guest: false }, { origin: "https://evil.test" })).status, 403);

  const late = await create();
  await b.ok("POST", "/api/auth/logout");
  assert.equal(await socket.closed, 4401, "signing out closes a socket opened with a pass");
  await assert.rejects(open(`?pass=${late}`), /refused 401/, "a pass doesn't outlive the sign-in");
});

test("two-factor sign-in, one-time codes and recovery codes", async () => {
  const b = await new Browser(server).signup("mfa");
  assert.equal((await b.call("PATCH", "/api/policy", { strictTwoFactor: true })).body.error.code, "needs_2fa");
  const { secret, recoveryCodes } = await b.enable2fa();
  assert.equal(recoveryCodes.length, 10);

  const other = new Browser(server);
  const login = () => other.ok("POST", "/api/auth/login", { username: "mfa", password: PASSWORD });
  const { ticket } = await login();
  assert.equal((await other.ok("GET", "/api/auth/me")).user, null, "a password alone doesn't sign in");
  const used = totpAt(secret, currentStep());
  assert.equal((await other.call("POST", "/api/auth/mfa", { ticket, code: used })).status, 401, "the enrolment code can't be replayed");
  await other.ok("POST", "/api/auth/mfa", { ticket, code: totpAt(secret, currentStep() + 1) });
  assert.equal((await other.ok("GET", "/api/auth/me")).user.twoFactor, true);

  const again = await login();
  await other.ok("POST", "/api/auth/mfa", { ticket: again.ticket, code: recoveryCodes[0] });
  assert.equal((await other.call("POST", "/api/auth/mfa", { ticket: again.ticket, code: recoveryCodes[0] })).status, 401);
  assert.equal((await other.call("POST", "/api/auth/mfa", { ticket: `${again.ticket}x`, code: recoveryCodes[1] })).status, 401);
  assert.equal((await b.ok("GET", "/api/account/2fa")).recoveryCodesLeft, 9);
});

test("the first account runs the site, and only the first", async () => {
  const fresh = await startServer();
  try {
    const people = await Promise.all(["one", "two", "three"].map((u) => new Browser(fresh).signup(u)));
    const roles = await Promise.all(people.map(async (b) => (await b.ok("GET", "/api/auth/me")).user.role));
    assert.deepEqual(roles.sort(), ["admin", "user", "user"], "even when they sign up at the same moment");
  } finally {
    await fresh.app.close();
  }
});

test("an administrator's reset link works once and ends every sign-in", async () => {
  const user = await new Browser(server).signup("forgot");
  assert.equal((await user.call("GET", "/api/admin/users")).status, 403);
  const [row] = (await boss.ok("GET", "/api/admin/users?q=forgot")).users;
  assert.equal((await user.call("POST", `/api/admin/users/${row.id}/reset-link`)).status, 403);
  const { url } = await boss.ok("POST", `/api/admin/users/${row.id}/reset-link`);
  const token = url.split("/reset-password#")[1];
  await new Browser(server).ok("POST", "/api/auth/reset-password", { token, password: "a brand new password" });
  assert.equal((await user.ok("GET", "/api/auth/me")).user, null);
  assert.equal((await user.call("POST", "/api/auth/reset-password", { token, password: "a brand new password" })).status, 400);
  await user.ok("POST", "/api/auth/login", { username: "forgot", password: "a brand new password" });
  const { events } = await user.ok("GET", "/api/audit");
  assert.ok(events.some((e: any) => e.action === "Reset Link Created" && e.actorName === "Boss"), "they can see who did it");
});

test("repeated wrong passwords are locked out", async () => {
  await new Browser(server).signup("brute");
  const b = new Browser(server);
  const statuses: number[] = [];
  for (let i = 0; i < 11; i++) statuses.push((await b.call("POST", "/api/auth/login", { username: "brute", password: "wrong" })).status);
  assert.deepEqual(new Set(statuses.slice(0, 10)), new Set([401]));
  assert.equal(statuses[10], 429);
});

test("disabling an account cuts it off", async () => {
  const victim = await new Browser(server).signup("victim");
  const { users } = await boss.ok("GET", "/api/admin/users?q=victim");
  await boss.ok("PATCH", `/api/admin/users/${users[0].id}`, { disabled: true });
  assert.equal((await victim.ok("GET", "/api/auth/me")).user, null);
  assert.equal((await victim.call("POST", "/api/auth/login", { username: "victim", password: PASSWORD })).status, 403);
  assert.equal((await victim.call("GET", "/api/admin/users")).status, 401);
});

test("a remembered browser stays signed in while it's used; others expire", async () => {
  const { authSessions, users } = schema;
  const username = "stay";
  await new Browser(server).signup(username);
  const [user] = await server.ctx.db.select().from(users).where(eq(users.username, username));
  const expiry = async (remember: boolean) => (await server.ctx.db.select().from(authSessions).where(eq(authSessions.userId, user!.id))).find((x) => x.remember === remember)!.expiresAt.getTime();
  const days = (n: number) => new Date(Date.now() + n * 86_400_000);
  const kept = new Browser(server);
  await kept.ok("POST", "/api/auth/login", { username, password: PASSWORD, remember: true });
  await server.ctx.db.update(authSessions).set({ expiresAt: days(3) }).where(eq(authSessions.userId, user!.id));
  const res = await kept.call("GET", "/api/auth/me");
  assert.match(res.headers.getSetCookie().join(), /Max-Age=7776000/);
  assert.ok((await expiry(true)) > days(89).getTime());
  assert.equal((await kept.call("GET", "/api/auth/me")).headers.getSetCookie().length, 0, "not on every request");
  assert.ok((await expiry(false)) < days(4).getTime(), "an ordinary sign-in isn't extended");
});
