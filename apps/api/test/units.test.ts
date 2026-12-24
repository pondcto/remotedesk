import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { hashPassword, Secrets, verifyPassword } from "../src/lib/crypto.ts";
import { toCsv, toPdf } from "../src/routes/activity.ts";
import { checkWebhookUrl, deliver, isPublicAddress } from "../src/webhooks.ts";

test("passwords, sealed secrets and tickets", async () => {
  const stored = await hashPassword("pässword");
  assert.ok(await verifyPassword(stored, "pa\u0308ssword"), "equivalent Unicode forms match");
  assert.ok(!(await verifyPassword(stored, "password")));
  const s = new Secrets("x".repeat(32));
  assert.equal(s.decrypt(s.encrypt("hello")), "hello");
  assert.throws(() => new Secrets("y".repeat(32)).decrypt(s.encrypt("hello")));
  const ticket = s.signTicket("mfa", { userId: "1" }, 1000);
  assert.equal(s.readTicket<{ userId: string }>("mfa", ticket)?.userId, "1");
  assert.equal(s.readTicket("guest", ticket), null, "a ticket only works for its own purpose");
  assert.equal(s.readTicket("mfa", s.signTicket("mfa", {}, -1)), null);
});

test("webhooks only reach public addresses", async () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.1", "172.20.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "64:ff9b::a00:1", "2002:7f00:1::"]) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
  assert.ok(isPublicAddress("8.8.8.8"));
  assert.ok(isPublicAddress("2606:4700:4700::1111"));
  assert.ok(checkWebhookUrl("http://example.com"));
  assert.ok(checkWebhookUrl("https://[::1]/"));
  assert.ok(checkWebhookUrl("https://2130706433/"), "numeric spellings of 127.0.0.1 are normalised");
  assert.equal(checkWebhookUrl("https://hooks.example.com/x"), null);
  await assert.rejects(deliver("https://localhost/", "{}", {}), /not public/);
});

test("exports defuse formulas and survive any script", async () => {
  assert.equal(toCsv([["=1+1", 'a"b', "ok"]]), '\uFEFF"\'=1+1","a""b","ok"\r\n');
  const pdf = await toPdf(Array.from({ length: 90 }, () => ["t", "東京", "Zoë", "a", "b".repeat(300), "", "", "ok"]), "Лог");
  assert.equal(Buffer.from(pdf.subarray(0, 4)).toString(), "%PDF");
});

test("production refuses to start half-configured", () => {
  assert.throws(() => loadConfig({ NODE_ENV: "production" }), /DATABASE_URL, APP_SECRET/);
  const full = { NODE_ENV: "production", DATABASE_URL: "postgres://x", APP_SECRET: "s".repeat(32) };
  assert.throws(() => loadConfig({ ...full, PUBLIC_URL: "http://remotemorrow.com" }), /https/);
  assert.throws(() => loadConfig({ ...full, PUBLIC_URL: "https://remotemorrow.com", RELAY_PORT: "3478" }), /TCP proxy/);
  assert.deepEqual(loadConfig({ ...full, PUBLIC_URL: "https://remotemorrow.com", RELAY_PORT: "3478", RAILWAY_TCP_PROXY_DOMAIN: "x.proxy.rlwy.net", RAILWAY_TCP_PROXY_PORT: "15140" }).relay, { port: 3478, address: "x.proxy.rlwy.net:15140" });
  assert.equal([...loadConfig({ ...full, PUBLIC_URL: "https://remotemorrow.com/" }).origins].join(), "https://remotemorrow.com,https://www.remotemorrow.com");
});
