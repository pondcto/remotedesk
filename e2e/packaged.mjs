// Starts the packaged host app and checks that everything native loads from the installed layout, then copies
// the installers to downloads/, where the website offers them (not with --check-only). Never pairs, as that would register it to start with the system.
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron } from "playwright-core";

const release = "apps/host/release";
const executablePath = [`${release}/win-unpacked/RemoteMorrow Host.exe`, `${release}/mac-arm64/RemoteMorrow Host.app/Contents/MacOS/RemoteMorrow Host`, `${release}/linux-unpacked/remotemorrow-host`].find(existsSync);
if (!executablePath) throw new Error("Nothing to check. Run: npm run dist -w @remotemorrow/host");
const dir = mkdtempSync(join(tmpdir(), "rm-packaged-"));
const windows = process.platform === "win32";
// On Windows it only runs under its service. "none" stands in for that, without the system rights.
const app = await _electron.launch({ executablePath, args: [`--user-data-dir=${dir}`, ...(windows ? ["--service=none"] : [])], timeout: 20_000 });
try {
  app.context().setDefaultTimeout(10_000);
  if (windows) {
    for (let left = 50; ; left--) {
      if (await new Promise((done) => connect("\\\\.\\pipe\\RemoteMorrow.Show").once("connect", () => done(true)).once("error", () => done(false)).resume())) break;
      if (!left) throw new Error("The app doesn't answer when asked to show its window");
      await new Promise((r) => setTimeout(r, 200));
    }
    const { WorkerTools } = await import("../apps/host/src/worker-tools.ts");
    const resources = resolve(release, "win-unpacked/resources");
    const nothing = { send() {}, frame() {}, finished() {}, terminal() {} };
    const tools = new WorkerTools(nothing, [join(resources, "service/RemoteMorrow.Service.exe"), "run-as-user", "--env", "ELECTRON_RUN_AS_NODE=1", "--", resolve(executablePath), join(resources, "app.asar/dist/worker.cjs")]);
    const { shell } = await tools.call("terminal.open", { cols: 80, rows: 24 });
    assert.ok((await tools.call("fs.places")).places.length > 0);
    console.log(`user process: files and ${shell} work`);
    await tools.close();
  }
  const window = app.windows().find((w) => w.url().includes("#main")) ?? (await app.waitForEvent("window", { predicate: (w) => w.url().includes("#main"), timeout: 10_000 }));
  await window.getByRole("heading", { name: "Pair this computer" }).waitFor();
  const found = await app.evaluate(async ({ app, desktopCapturer }) => {
    const load = process.getBuiltinModule("module").createRequire(`${app.getAppPath()}/dist/main.cjs`);
    const windows = process.platform === "win32";
    const terminal = await new Promise((done) => {
      const t = load("node-pty").spawn(windows ? "cmd.exe" : "/bin/sh", windows ? ["/c", "echo pty-works"] : ["-c", "echo pty-works"], {});
      let out = "";
      t.onData((d) => (out += d));
      t.onExit(() => done(out.includes("pty-works")));
      setTimeout(done, 8000, false);
    });
    return {
      packaged: app.isPackaged, terminal, koffi: typeof load("koffi").load === "function", processes: (await load("systeminformation").processes()).list.length > 5,
      screens: (await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } })).length,
    };
  });
  console.log(found);
  assert.ok(found.packaged && found.terminal && found.koffi && found.processes && found.screens > 0);
} finally {
  await app.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
}
for (const name of process.argv.includes("--check-only") ? [] : readdirSync(release).filter((n) => /\.(exe|dmg|AppImage|deb|rpm)$/.test(n))) {
  copyFileSync(join(release, name), join("downloads", name));
  console.log(`downloads/${name}`);
}
process.exit(0);
