// Runs the real API, website, host app and browser on this computer, isolated from any installed copy.
// The host shares a test pattern instead of the desktop, and input is written to a file instead of being injected.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron, chromium } from "playwright-core";

const root = resolve(import.meta.dirname, "..");
export const output = join(root, "e2e/output");
mkdirSync(output, { recursive: true });

const freePort = () => new Promise((done) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address();
    s.close(() => done(port));
  });
});
export const until = async (what, check, ms = 20_000) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      const value = await check();
      if (value) return value;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${what}${last ? `: ${last.message}` : ""}`);
};

/** The API's address in split mode. Fixed, as it becomes part of the website when that is built. */
export const SPLIT_API_PORT = 41999;
/** The build and its settings for each way to host the website and the API on different addresses. */
export const SPLITS = {
  /** Both under one domain, so the browser sends the sign-in cookie to either. */
  1: { NEXT_DIST_DIR: ".next-split", NEXT_PUBLIC_API_URL: `http://localhost:${SPLIT_API_PORT}` },
  /** The API on its host's own domain. "127.0.0.1" and "localhost" count as different sites, so no cookies there. Vercel passes on /api. */
  vercel: { NEXT_DIST_DIR: ".next-vercel", VERCEL: "1", API_URL: `http://127.0.0.1:${SPLIT_API_PORT}` },
};

/** `browserArgs`: extra switches for the viewer's browser. */
export async function startRig({ browserArgs = [] } = {}) {
  // Like Vercel and Railway: website and API on different addresses. Needs its own build, see "test:split" in package.json.
  const split = SPLITS[process.env.E2E_SPLIT];
  const viaWebsite = !split?.NEXT_PUBLIC_API_URL;
  const build = split?.NEXT_DIST_DIR ?? process.env.NEXT_DIST_DIR ?? ".next";
  if (!existsSync(join(root, "apps/web", build, "BUILD_ID"))) throw new Error("Build the website first: npm run build -w @remotemorrow/web");
  const dir = mkdtempSync(join(tmpdir(), "rm-e2e-"));
  const [apiPort, webPort] = [await freePort(), await freePort()];
  const web = `http://localhost:${webPort}`;
  /** Forces everything through the built-in relay, as on networks that allow nothing direct. */
  const relay = process.env.E2E_RELAY === "1" ? await freePort() : null;
  const children = [];
  const log = { api: "", web: "" };
  const start = (name, args, cwd, env) => {
    const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (d) => (log[name] += d));
    child.stderr.on("data", (d) => (log[name] += d));
    children.push(child);
    return child;
  };
  const startApi = () => start("api", ["src/index.ts"], join(root, "apps/api"), { NODE_ENV: "development", PORT: String(apiPort), PUBLIC_URL: web, DATA_DIR: join(dir, "db"), STUN_URLS: "", ...(relay ? { RELAY_PORT: String(relay), RELAY_ADDRESS: `localhost:${relay}` } : {}), LOG_LEVEL: "info" });
  let api = startApi();
  const apiUp = () => until("API", async () => (await fetch(`http://127.0.0.1:${apiPort}/api/health`)).ok);
  // Rewrites are fixed at build time, so a small proxy stands in for Caddy and splits /api and /ws off to the API.
  const nextPort = await freePort();
  start("web", [join(root, "node_modules/next/dist/bin/next"), "start", "--port", String(nextPort)], join(root, "apps/web"), { NODE_ENV: "production", ...split });
  const { createProxy } = await import("./proxy.mjs");
  // In split mode this proxy never leads from the website's address to the API, or a wrong address would go unnoticed.
  const proxies = split
    ? [await createProxy(webPort, { api: nextPort, web: nextPort }, { sockets: false }), await createProxy(SPLIT_API_PORT, { api: apiPort, web: apiPort })]
    : [await createProxy(webPort, { api: apiPort, web: nextPort })];
  const proxy = { pending: () => proxies.flatMap((p) => p.pending()), close: () => proxies.forEach((p) => p.close()) };
  const killAll = () => {
    for (const c of children) {
      if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(c.pid), "/t", "/f"]);
      else c.kill();
    }
  };
  process.once("exit", killAll); // Whatever goes wrong, nothing stays behind.
  try {
    await Promise.all([apiUp(), until("website", async () => (await fetch(web)).ok)]);
  } catch (err) {
    killAll();
    throw new Error(`${err.message}\n--- api\n${log.api.slice(-1500)}\n--- web\n${log.web.slice(-1500)}`);
  }

  const inputLog = join(dir, "input.jsonl");
  /** `service` runs it the way the Windows service does, apart from the system rights: helper programs, hidden until asked. */
  const service = process.env.E2E_SERVICE === "1";
  const host = async ({ pattern = true, args = [] } = {}) => {
    const userData = join(dir, "host");
    const app = await _electron.launch({
      executablePath: join(root, "node_modules/electron/dist", process.platform === "win32" ? "electron.exe" : "electron"), args: [join(root, "apps/host"), ...(service ? ["--service=none"] : []), ...args],
      env: { ...process.env, RM_SERVER: `http://127.0.0.1:${apiPort}`, RM_USER_DATA: userData, RM_TEST_PATTERN: pattern ? "1" : "0", RM_TEST_SECURE: process.env.E2E_SECURE ?? "0", RM_TEST_INPUT: inputLog },
    });
    log.host ??= "";
    app.process().stderr.on("data", (d) => (log.host += d));
    app.process().stdout.on("data", (d) => (log.host += d));
    if (service) {
      const pipe = `\\\\.\\pipe\\RemoteMorrow.Show.${createHash("sha256").update(userData).digest("hex").slice(0, 12)}`;
      await until("the host to answer when asked to show itself", () => new Promise((done) => connect(pipe).once("connect", () => done(true)).once("error", () => done(false)).resume()));
    }
    return app;
  };
  /** Host windows are told apart by their address, since their order isn't fixed. */
  const hostWindow = (app, hash) => until(`host window ${hash}`, () => app.windows().find((w) => w.url().includes(hash)));
  const browser = await chromium.launch({ channel: process.env.E2E_BROWSER ?? (process.platform === "win32" ? "msedge" : "chrome"), args: ["--disable-features=WebRtcHideLocalIpsWithMdns", ...browserArgs] });

  /** Only the browser is told to use nothing but the relay. The relay can then only reach the host's own relay address. */
  const relayOnly = (context) => relay && context.addInitScript(() => {
    const Real = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends Real {
      constructor(config) { super({ ...config, iceTransportPolicy: "relay" }); }
    };
    window.RTCPeerConnection.generateCertificate = Real.generateCertificate.bind(Real);
  });

  return {
    relay: !!relay, relayOnly, service, split: split && process.env.E2E_SPLIT, dir, inputLog, web, publicApi: viaWebsite ? web : split.NEXT_PUBLIC_API_URL, api: `http://127.0.0.1:${apiPort}`, log, browser, host, hostWindow, pending: proxy.pending,
    async restartApi() {
      const gone = new Promise((r) => api.once("exit", r));
      api.kill();
      await gone;
      children.splice(children.indexOf(api), 1);
      api = startApi();
      await apiUp();
    },
    inputs: () => (existsSync(inputLog) ? readFileSync(inputLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []),
    async stop(app) {
      await app?.close().catch(() => {});
      await browser.close();
      proxy.close();
      killAll();
      await new Promise((r) => setTimeout(r, 500));
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

/** Pairs a freshly started host with a new account, and connects to it from `page`. Resolves once the picture is there. */
export async function openSession(rig, app, page, username) {
  const PIN = "482915";
  const ui = await rig.hostWindow(app, "#main");
  await page.goto(rig.web);
  const post = (path, body) => page.evaluate(([p, b]) => fetch(`/api${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json()), [path, body]);
  await post("/auth/signup", { name: "Test", username, password: "correct horse battery" });
  const { code } = await post("/pairing", {});
  await ui.getByLabel("Provisioning code").fill(code);
  await ui.getByRole("button", { name: "Pair computer" }).click();
  await ui.getByText("Unattended access", { exact: true }).click();
  await ui.getByLabel(/^PIN/).fill(PIN);
  await ui.getByLabel("Repeat PIN").fill(PIN);
  await ui.getByRole("button", { name: "Save PIN" }).click();
  await page.goto(`${rig.web}/dashboard`);
  await page.getByRole("link", { name: /Connect \(Remote Control\)/ }).click();
  await until("ready", () => page.getByRole("button", { name: "Authorize & Connect" }).isEnabled());
  await page.getByLabel("Enter Session Passcode").fill(PIN);
  await page.getByRole("button", { name: "Authorize & Connect" }).click();
  const video = page.getByTestId("remote-video");
  await until("a picture", () => video.evaluate((v) => v.videoWidth > 0 && v.getVideoPlaybackQuality().totalVideoFrames > 5));
  return video;
}
