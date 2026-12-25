// Measures how long it takes from pressing a key in the browser until the browser shows what that key changed on the real
// screen: input, capture, encoding, network, decoding and display. Only the last step of input is left out, as nothing is
// typed: the host writes keys to a file, and a test window watches that. Prints numbers only; no picture is kept.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { openSession, startRig } from "./rig.mjs";

/**
 * What half of the pictures must stay under, in milliseconds, for a connection without any distance. This includes what a
 * person at the computer waits for too: up to two pictures until Windows has composed the change, and one until the monitor shows it.
 * That is 30 ms on a still screen and 45 ms on a moving one, at 60 Hz. The same version varies between runs, by up to 30 ms when
 * scrolling, so these only catch large steps back. To compare two versions, measure them in turns.
 */
const SCENES = { still: 60, moving: 85, scrolling: 110 };
const SAMPLES = Number(process.env.E2E_SAMPLES ?? 40);

/** Runs in the page. Presses a key at random moments and watches one spot of the picture. */
export function sample(video, count) {
  const surface = document.querySelector("[data-testid=surface]");
  const spot = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
  const light = () => {
    // The picture can be smaller than the screen for a while, so this is a share of it: 300, 200 on a screen of 1920 x 1080.
    spot.drawImage(video, video.videoWidth * 0.156, video.videoHeight * 0.185, 1, 1, 0, 0, 1, 1);
    return spot.getImageData(0, 0, 1, 1).data[1] > 128;
  };
  return new Promise((done) => {
    const results = [];
    let sent = 0, was = light(), missed = 0;
    const press = () => {
      sent = performance.now();
      for (const type of ["keydown", "keyup"]) surface.dispatchEvent(new KeyboardEvent(type, { code: "KeyA", key: "a", bubbles: true, cancelable: true }));
    };
    const giveUp = setInterval(() => {
      if (!sent || performance.now() - sent < 1000) return;
      missed++;
      if (missed > 3) { clearInterval(giveUp); done({ results, missed }); }
      else press();
    }, 500);
    const onFrame = (now, frame) => {
      const is = light();
      if (sent && is !== was) {
        // Browsers that draw without a graphics card leave out the time until the monitor shows it: one picture at 60 Hz.
        const shown = Math.max(frame.expectedDisplayTime, now + 1000 / 60);
        results.push({ total: shown - sent, afterArrival: shown - (frame.receiveTime ?? NaN) });
        sent = 0;
        if (results.length === count) { clearInterval(giveUp); return done({ results, missed }); }
        setTimeout(press, 80 + Math.random() * 170);
      }
      was = is;
      video.requestVideoFrameCallback(onFrame);
    };
    video.requestVideoFrameCallback(onFrame);
    press();
  });
}
export const spread = (values) => {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b), at = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
  return { median: at(0.5), p95: at(0.95), max: s.at(-1) };
};
export const text = ({ median, p95, max }) => `median ${median?.toFixed(0)} ms, 95% within ${p95?.toFixed(0)} ms, worst ${max?.toFixed(0)} ms`;

export const openWindow = (rig, scene) => spawn("powershell.exe", ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", "e2e/latency-window.ps1", "-File", rig.inputLog, "-Scene", scene], { stdio: ["ignore", "ignore", "inherit"] });

if (process.argv[1]?.endsWith("latency.mjs")) {
  // The viewer's browser is normally on another computer. Here it would take the graphics card away from the screen that is measured.
  const rig = await startRig({ browserArgs: ["--disable-gpu"] });
  let app, window, failed = false;
  try {
    const context = await rig.browser.newContext({ viewport: { width: 1600, height: 900 } });
    context.setDefaultTimeout(15_000);
    await rig.relayOnly(context);
    const page = await context.newPage();
    app = await rig.host({ pattern: false });
    app.context().setDefaultTimeout(8000);
    const video = await openSession(rig, app, page, "latency");
    for (const [scene, limit] of Object.entries(SCENES)) {
      window = openWindow(rig, scene);
      await page.waitForTimeout(3500); // The first picture of a session is large, and the connection works up to full speed.
      const { results, missed } = await video.evaluate(sample, SAMPLES);
      window.kill();
      const total = spread(results.map((r) => r.total));
      console.log(`${scene.padEnd(9)} screen, key to picture: ${text(total)}${missed ? `, ${missed} missed` : ""}`);
      if (total.median > limit) { failed = true; console.log(`     more than ${limit} ms`); }
      assert.equal(results.length, SAMPLES);
    }
  } catch (err) {
    failed = true;
    console.error(`FAIL ${err.stack}\n${(rig.log.host ?? "").slice(-1500)}`);
  } finally {
    window?.kill();
    await rig.stop(app);
  }
  console.log(failed ? "FAILED" : "PASSED");
  process.exit(failed ? 1 : 0);
}
