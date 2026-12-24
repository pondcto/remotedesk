import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Browser, ORIGIN, startServer, type TestServer } from "./helpers.ts";

// How the API behaves behind Vercel and Railway, with the outside services it calls played by this file.
const outside: Record<string, () => Response> = {
  "https://api.github.com": () => Response.json({ assets: [
    { name: "RemoteMorrow-Host-1.0.0-win-x64.exe", size: 5, browser_download_url: "https://github.com/o/r/releases/download/v1/RemoteMorrow-Host-1.0.0-win-x64.exe" },
    { name: "notes.txt", size: 1, browser_download_url: "https://github.com/o/r/notes.txt" },
  ] }),
};
const real = globalThis.fetch;
let server: TestServer;
before(async () => {
  globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const answer = outside[new URL(String(input)).origin];
    if (!answer) return real(input, init);
    return answer();
  }) as typeof fetch;
  server = await startServer({
    CLIENT_IP_HEADER: "X-Real-IP", DOWNLOADS_GITHUB_REPO: "o/r",
  });
});
after(async () => {
  globalThis.fetch = real;
  await server.app.close();
});

test("only the website, with or without www, may call from a browser", async () => {
  const ask = (origin: string, method = "OPTIONS") => real(`${server.base}/api/auth/login`, { method, headers: { origin, "access-control-request-method": "POST" } });
  for (const origin of [ORIGIN, ORIGIN.replace("//", "//www.")]) {
    const res = await ask(origin);
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("access-control-allow-origin"), origin);
    assert.equal(res.headers.get("access-control-allow-credentials"), "true");
    assert.match(res.headers.get("access-control-allow-methods")!, /PATCH/);
  }
  for (const origin of ["https://evil.test", "https://remotemorrow.test.evil.test", "http://remotemorrow.test", "null"]) {
    const res = await ask(origin);
    assert.equal(res.headers.get("access-control-allow-origin"), null, origin);
    assert.equal((await ask(origin, "POST")).status, 403, origin);
  }
});

test("the visitor's address comes from the hosting provider's header, not from what the visitor claims", async () => {
  const b = new Browser(server);
  const headers = { "x-real-ip": "203.0.113.9", "x-forwarded-for": "1.2.3.4" };
  const res = await b.call("POST", "/api/auth/signup", { name: "A", username: "ip-check", password: "correct horse battery" }, headers);
  assert.equal(res.status, 201);
  const { sessions } = (await b.call("GET", "/api/auth/sessions", undefined, headers)).body;
  assert.equal(sessions[0].ip, "203.0.113.9");
});

test("installers come from the latest GitHub release", async () => {
  const { installers } = await new Browser(server).ok("GET", "/api/downloads");
  assert.deepEqual(installers.map((i: any) => [i.os, i.kind, i.url]), [["windows", "exe", "https://github.com/o/r/releases/download/v1/RemoteMorrow-Host-1.0.0-win-x64.exe"]]);
});
