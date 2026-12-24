// Proves the Windows service with real system rights: administrator prompts and the Ctrl+Alt+Del screen can be seen and
// answered, while the terminal has only the signed-in person's rights.
//
// Windows asks for permission once at the start. After that the test works alone: it shows a small window, clicks it from the
// browser, and cancels the administrator prompt that this opens. It needs the mouse and keyboard for about a minute, so leave
// them alone meanwhile. No picture is kept. Everything installed is removed at the end.
//
// With --rehearse the same things run as the current user, without a prompt: everything but the protected screens and clicks.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join, resolve } from "node:path";
import { hashPin } from "../apps/host/src/gate.ts";
import { startRig, until } from "./rig.mjs";

const exe = resolve("apps/host/release/win-unpacked/resources/service/RemoteMorrow.Service.exe");
if (!existsSync(exe)) throw new Error("Build it first: npm run build:service, then npm run dist -w @remotemorrow/host");
const rehearse = process.argv.includes("--rehearse");
const PIN = "482915";
const rig = await startRig();
const file = (name) => join(rig.dir, name);
const has = (name) => existsSync(file(name));
const powershell = (command) => spawn("powershell.exe", ["-NoProfile", "-Command", command], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
let failed = false, asked = false, supervisor = null;
/** What the service does, minus the service. */
function superviseAsUser(userData) {
  const start = () => spawn(exe, ["console", resolve("apps/host/release/win-unpacked/RemoteMorrow Host.exe"), `--server=${rig.api}`, `--user-data-dir=${userData}`], { stdio: ["pipe", "ignore", "inherit"] });
  let child = start();
  const end = () => new Promise((r) => { child.once("close", r); child.stdin.end(); });
  const timer = setInterval(async () => {
    if (!has("restart")) return;
    rmSync(file("restart"));
    await end();
    child = start();
  }, 200);
  return { stop: () => (clearInterval(timer), end()) };
}
/** A failure is noted and the rest still runs, as every attempt costs someone a permission prompt. */
const step = async (name, run, { essential = false } = {}) => {
  const t = Date.now();
  const took = () => `(${((Date.now() - t) / 1000).toFixed(1)}s)`;
  try {
    const note = await run();
    console.log(`ok   ${name}${note ? `: ${note}` : ""} ${took()}`);
  } catch (err) {
    failed = true;
    console.log(`FAIL ${name}: ${err.message.split("\n")[0]} ${took()}`);
    if (essential) throw new Error("can't continue without that");
  }
};

try {
  const page = await (await rig.browser.newContext({ viewport: { width: 1344, height: 756 } })).newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(rig.web);
  const post = (path, body) => page.evaluate(([p, b]) => fetch(`/api${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json()), [path, body]);
  await post("/auth/signup", { name: "Service Test", username: "service", password: "correct horse battery" });
  const { code } = await post("/pairing", { name: "This PC" });
  const paired = await (await fetch(`${rig.api}/api/host/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, info: { hostname: "test", os: "windows", osVersion: "Windows", clientVersion: "1.0.0", localIp: "", unattended: true } }) })).json();
  writeFileSync(file("seed.json"), JSON.stringify({ pairing: { ...paired, token: { plain: paired.token } }, pinHash: await hashPin(PIN) }));

  if (rehearse) {
    const userData = join(rig.dir, "installed");
    mkdirSync(userData);
    writeFileSync(join(userData, "host.json"), readFileSync(file("seed.json")));
    supervisor = superviseAsUser(userData);
    writeFileSync(file("ready"), "");
  }
  const quote = (s) => `'${s.replaceAll("'", "''")}'`;
  const script = resolve("e2e/service-elevated.ps1");
  const line = `-NoProfile -ExecutionPolicy Bypass -File "${script}" -Exe "${exe}" -Server "${rig.api}" -Work "${rig.dir}"`;
  if (!rehearse) console.log("Windows now asks for permission. Please choose Yes, then leave the mouse and keyboard alone.");
  const elevate = powershell(rehearse ? "exit 0" : `Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -ArgumentList ${quote(line)}`);
  let refused = "";
  elevate.stderr.on("data", (d) => (refused += d));
  elevate.once("close", (c) => c && (refused ||= "refused"));
  await until("permission", () => { if (refused) throw new Error("permission wasn't given"); return has("ready") || has("finished"); }, 90_000);
  asked = true;
  assert.ok(has("ready"), "installing the service failed");

  const video = page.getByTestId("remote-video"), surface = page.getByTestId("surface");
  const frames = () => video.evaluate((v) => v.getVideoPlaybackQuality().totalVideoFrames);
  /**
   * Whether the picture shows the magenta test window, and whether it shows anything at all. Comparing whole pictures
   * wouldn't do: something always moves on a desktop in use.
   */
  const look = () => video.evaluate((v) => {
    const c = Object.assign(document.createElement("canvas"), { width: 96, height: 54 }), g = c.getContext("2d");
    g.drawImage(v, 0, 0, 96, 54);
    const d = g.getImageData(0, 0, 96, 54).data, n = 96 * 54;
    let window = 0, lit = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] > 200 && d[i + 1] < 70 && d[i + 2] > 140) window++;
      if (d[i] + d[i + 1] + d[i + 2] > 90) lit++;
    }
    return { window: window / n, lit: lit / n };
  });
  const percent = (x) => `${(x * 100).toFixed(1)}%`;
  const windowShows = () => until("the test window in the picture", async () => (await look()).window > 0.02, 10_000);
  const secure = (on) => until(`Windows to ${on ? "show its protected" : "leave the protected"} screen`, async () => (await page.getByTestId("status").getAttribute("data-secure")) === String(on), 12_000);
  const sees = async () => {
    await secure(true);
    const now = await until("the protected screen in the picture", async () => { const l = await look(); return l.window < 0.005 && l; }, 10_000);
    assert.ok(now.lit > 0.02, "the picture is black");
    return `${percent(now.lit)} of the picture is lit, and the desktop is gone from it`;
  };
  const leaves = async () => {
    await page.waitForTimeout(800);
    await surface.press("Escape");
    await secure(false);
  };

  await step("the computer comes online through the service", async () => {
    await page.goto(`${rig.web}/dashboard`);
    await page.getByRole("link", { name: /Connect \(Remote Control\)/ }).waitFor({ timeout: 30_000 });
  }, { essential: true });
  await step("connect by PIN and see the screen", async () => {
    await page.getByRole("link", { name: /Connect \(Remote Control\)/ }).click();
    await until("ready", () => page.getByRole("button", { name: "Authorize & Connect" }).isEnabled());
    await page.getByLabel("Enter Session Passcode").fill(PIN);
    await page.getByRole("button", { name: "Authorize & Connect" }).click();
    await until("a picture", () => video.evaluate((v) => v.videoWidth > 0 && v.getVideoPlaybackQuality().totalVideoFrames > 3));
    return video.evaluate((v) => `${v.videoWidth}x${v.videoHeight}`);
  }, { essential: true });
  await step("the terminal runs as the signed-in person, not as the system", async () => {
    await page.getByTestId("tool-terminal").click();
    await until("prompt", async () => /PS /.test(await page.getByTestId("terminal").innerText()));
    await page.getByTestId("command").fill("whoami; ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole('Administrators')");
    await page.getByTestId("command").press("Enter");
    const text = await until("answer", async () => { const t = await page.getByTestId("terminal").innerText(); return /^(True|False)\s*$/m.test(t) && t; });
    assert.match(text.toLowerCase(), new RegExp(`\\\\${userInfo().username.toLowerCase()}\\s`));
    assert.match(text, /^False\s*$/m, "no administrator rights either");
    await page.getByRole("tab", { name: "Desktop Control" }).click();
  });
  // Windows only shows an administrator prompt at once for the window in use, so it takes a real window and a real click.
  let said = "";
  const window = spawn("powershell.exe", ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", resolve("e2e/prompt-window.ps1")], { stdio: ["ignore", "pipe", "ignore"] });
  window.stdout.on("data", (x) => (said += x));
  try {
    await step("the test window shows in the picture", async () => {
      await windowShows();
      assert.equal(await page.getByTestId("status").getAttribute("data-secure"), "false");
      return percent((await look()).window);
    }, { essential: true });
    if (!rehearse) {
      await step("Ctrl+Alt+Del: its screen can be seen, and Escape leaves it", async () => {
        await page.getByRole("button", { name: /Ctrl\+Alt\+Del/ }).click();
        await page.getByRole("menuitem", { name: "Send Ctrl+Alt+Del" }).click();
        const seen = await sees();
        await leaves();
        await windowShows();
        return seen;
      });
      await step("clicking from the browser opens an administrator prompt, which can be seen and cancelled", async () => {
        const at = await video.evaluate((v) => { const r = v.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
        await page.mouse.click(at.x, at.y);
        await until("the click to arrive", () => said.includes("clicked"), 8000);
        const seen = await sees();
        await leaves();
        await until("the prompt's answer", () => /cancelled|accepted/.test(said), 8000);
        assert.match(said, /cancelled/);
        return seen;
      });
    }
  } finally {
    window.kill();
  }
  await step("after the service restarts, the page reconnects by itself", async () => {
    writeFileSync(file("restart"), "");
    await page.getByRole("heading", { name: /Waiting for This PC/ }).waitFor();
    await video.waitFor({ timeout: 40_000 });
    await until("frames", async () => (await frames()) > 3);
  });
  await step("sound comes through", async () => {
    await page.getByRole("button", { name: /Audio/ }).click();
    await until("the sound track", () => video.evaluate((v) => { const t = v.srcObject.getAudioTracks()[0]; return t && !t.muted; }), 8000);
    const trouble = await page.getByText(/Sound isn't available/).count();
    assert.equal(trouble, 0, "the host reported that sound isn't available");
  });
} catch (err) {
  failed = true;
  console.error(`FAIL ${err.stack}\n--- api\n${rig.log.api.split("\n").filter((l) => /"level":[45]0/.test(l)).join("\n").slice(-1500)}`);
} finally {
  writeFileSync(file("stop"), "");
  if (rehearse) await supervisor?.stop();
  else if (asked) await until("cleaning up", () => has("finished"), 45_000).catch((e) => { failed = true; console.error(e.message); });
  for (const name of ["elevated.log", "host.log"]) if (has(name)) console.log(`--- ${name}\n${readFileSync(file(name), "utf8").trim().slice(-2500)}`);
  await rig.stop();
}
console.log(failed ? "FAILED" : "PASSED");
process.exit(failed ? 1 : 0);
