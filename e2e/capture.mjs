// Checks real screen and sound capture on this computer. Prints measurements only; no picture is kept.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { startRig, until } from "./rig.mjs";

const rig = await startRig();
let app, mover, failed = false;
try {
  const context = await rig.browser.newContext({ viewport: { width: 1600, height: 900 } });
  await rig.relayOnly(context);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  app = await rig.host({ pattern: false });
  app.context().setDefaultTimeout(8000);
  const ui = await rig.hostWindow(app, "#main");
  await page.goto(rig.web);
  const post = (path, body) => page.evaluate(([p, b]) => fetch(`/api${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json()), [path, body]);
  await post("/auth/signup", { name: "Test", username: "capture", password: "correct horse battery" });
  const { code } = await post("/pairing", {});
  await ui.getByLabel("Provisioning code").fill(code);
  await ui.getByRole("button", { name: "Pair computer" }).click();
  await ui.getByText("Unattended access", { exact: true }).click();
  await ui.getByLabel(/^PIN/).fill("482915");
  await ui.getByLabel("Repeat PIN").fill("482915");
  await ui.getByRole("button", { name: "Save PIN" }).click();
  await page.goto(`${rig.web}/dashboard`);
  await page.getByRole("link", { name: /Connect \(Remote Control\)/ }).click();
  await until("ready", () => page.getByRole("button", { name: "Authorize & Connect" }).isEnabled());
  await page.getByLabel("Enter Session Passcode").fill("482915");
  await page.getByRole("button", { name: "Authorize & Connect" }).click();
  const video = page.getByTestId("remote-video");
  await until("a picture", () => video.evaluate((v) => v.videoWidth > 0 && v.getVideoPlaybackQuality().totalVideoFrames > 5));

  // Something has to move for a screen to produce frames. Not a browser window: those stop drawing while the monitor is off.
  mover = spawn("powershell.exe", ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", "e2e/moving-window.ps1"], { stdio: "ignore" });
  await page.waitForTimeout(1500);
  const measure = async (label) => {
    const sample = () => video.evaluate((v) => ({ n: v.getVideoPlaybackQuality().totalVideoFrames, t: performance.now(), w: v.videoWidth, h: v.videoHeight }));
    const a = await sample();
    await page.waitForTimeout(4000);
    const b = await sample();
    const fps = ((b.n - a.n) * 1000) / (b.t - a.t);
    console.log(`${label}: ${b.w}x${b.h} at ${fps.toFixed(0)} fps. ${(await page.getByTestId("session-line").innerText()).split("•").at(-2).trim()}`);
    return { ...b, fps };
  };
  const screen = await app.evaluate(({ screen }) => { const d = screen.getPrimaryDisplay(); return [d.bounds.width * d.scaleFactor, d.bounds.height * d.scaleFactor].map(Math.round); });
  await page.waitForTimeout(6000); // The encoder starts small and works up to full size.
  const auto = await measure("automatic");
  assert.deepEqual([auto.w, auto.h], screen, "the whole screen, at full resolution");
  // The protected-screen route is meant for nearly still pictures and stops at 15 a second.
  // Without a monitor it takes over for the whole desktop, at up to 30.
  const enough = process.env.E2E_SECURE === "1" ? 8 : 18;
  assert.ok(auto.fps > enough, `only ${auto.fps} fps`);
  // The test window is dark blue with a yellow bar. Finding both where they belong means place and colours are right.
  const colours = () => video.evaluate((v) => {
    const c = Object.assign(document.createElement("canvas"), { width: 300, height: 1 }), g = c.getContext("2d");
    g.drawImage(v, 100, 230, 300, 1, 0, 0, 300, 1);
    const d = g.getImageData(0, 0, 300, 1).data;
    const near = (r, gr, b) => Array.from({ length: 300 }, (_, i) => i * 4).filter((i) => Math.abs(d[i] - r) + Math.abs(d[i + 1] - gr) + Math.abs(d[i + 2] - b) < 75).length;
    return { blue: near(17, 34, 51), yellow: near(255, 204, 0) };
  });
  await until("the right colours in the right place", async () => { const c = await colours(); return c.blue > 60 && c.yellow > 60; }, 8000);
  console.log("colours and position: correct");
  await page.getByRole("button", { name: "Settings" }).click();
  for (const mode of ["sharp", "smooth"]) {
    await page.getByLabel("Picture quality").selectOption(mode);
    await page.waitForTimeout(1500);
    assert.ok((await measure(mode)).fps > Math.min(enough, 15));
  }
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: /Audio/ }).click();
  const audio = await until("the audio track to flow", () => video.evaluate((v) => { const t = v.srcObject.getAudioTracks()[0]; return t && !t.muted && t.readyState; }));
  console.log(`system sound: track ${audio}`);
  if (/direct capture/.test(rig.log.host ?? "")) console.log("the host switched to direct capture");
  assert.ok(!/Session .*:/.test(rig.log.host ?? ""), rig.log.host);
} catch (err) {
  failed = true;
  console.error(`FAIL ${err.stack}\n${(rig.log.host ?? "").slice(-1500)}`);
} finally {
  mover?.kill();
  await rig.stop(app);
}
console.log(failed ? "FAILED" : "PASSED");
process.exit(failed ? 1 : 0);
