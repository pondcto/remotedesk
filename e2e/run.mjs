import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { output, startRig, until } from "./rig.mjs";

const started = Date.now();
// For debugging only: E2E_SKIP="terminal,files" leaves out steps whose name contains any of these.
const skip = (process.env.E2E_SKIP ?? "").split(",").filter(Boolean);
const step = async (name, run) => {
  if (skip.some((k) => name.includes(k))) return console.log(`SKIPPED ${name}`);
  const t = Date.now();
  await run();
  console.log(`ok   ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`);
};
const rig = await startRig();
console.log(`${rig.relay ? "through the relay, " : ""}${rig.split ? `split addresses (${rig.split}), ` : ""}${rig.service ? "service mode, " : ""}rig up after ${((Date.now() - started) / 1000).toFixed(1)}s`);
let app, page, failed = false;
const problems = [];
/** While the server is down on purpose, asking it for a new socket pass fails, and browsers log that. */
let serverDown = false;

try {
  const context = await rig.browser.newContext({ viewport: { width: 1344, height: 756 }, permissions: ["clipboard-read", "clipboard-write"], acceptDownloads: true });
  context.setDefaultTimeout(15_000);
  await rig.relayOnly(context);
  page = await context.newPage();
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  page.on("console", (m) => {
    const { url } = m.location();
    if (m.type() === "error" && !(serverDown && url.endsWith("/api/socket-pass"))) problems.push(`console: ${m.text()} (${url})`);
  });
  const shot = (name, p = page) => p.screenshot({ path: join(output, `${name}.png`) });
  const PIN = "482915";
  const button = (name, p = page) => p.getByRole("button", { name, exact: true });

  const startHost = async () => {
    const started = await rig.host();
    started.context().setDefaultTimeout(10_000);
    const watch = (w) => w.on("pageerror", (e) => problems.push(`host ${w.url().split("/").at(-1)}: ${e.message}`));
    started.windows().forEach(watch);
    started.on("window", watch);
    return started;
  };
  await step("landing page", async () => {
    await page.goto(rig.web);
    await page.getByRole("heading", { name: /Access and Control/ }).waitFor();
    await shot("1-landing");
  });
  await step("sign up", async () => {
    await page.goto(`${rig.web}/signup`);
    await page.getByLabel("Your name").fill("David Miller");
    await page.getByLabel("Username").fill("David");
    await page.getByLabel("Password", { exact: true }).fill("correct horse battery");
    await page.getByLabel("Repeat password").fill("correct horse batery");
    await button("Create account").click();
    await page.getByText("The two passwords don't match.").waitFor();
    await page.getByLabel("Repeat password").fill("correct horse battery");
    await button("Create account").click();
    await page.getByText("Add your first computer").waitFor();
  });
  await step("pair the host app with the code from the website", async () => {
    app = await startHost();
    const ui = await rig.hostWindow(app, "#main");
    await page.goto(`${rig.web}/add-device`);
    const code = await until("pairing code", async () => /\d{3} - \d{3} - \d{3}/.exec(await page.getByTestId("pairing-code").innerText())?.[0]);
    await page.getByLabel("Device Nickname").fill("Workstation-Main");
    await page.getByLabel(/Enable Unattended Access/).check();
    await shot("2-add-device");
    await page.waitForTimeout(700); // Lets the debounced options reach the code.
    await ui.getByLabel("Provisioning code").fill(code);
    await shot("host-1-pair", ui);
    await ui.getByRole("button", { name: "Pair computer" }).click();
    await page.getByText("Workstation-Main is paired").waitFor();
    await ui.getByLabel(/^PIN/).fill("123456");
    await ui.getByLabel("Repeat PIN").fill("123456");
    await ui.getByRole("button", { name: "Save PIN" }).click();
    await ui.getByText(/aren't all the same or in sequence/).waitFor();
    await ui.getByLabel(/^PIN/).fill(PIN);
    await ui.getByLabel("Repeat PIN").fill(PIN);
    await ui.getByRole("button", { name: "Save PIN" }).click();
    await ui.getByRole("heading", { name: "Workstation-Main" }).waitFor();
    await shot("host-2-main", ui);
  });
  await step("the computer shows as online on the dashboard", async () => {
    await page.goto(`${rig.web}/dashboard`);
    await page.getByRole("link", { name: /Connect \(Remote Control\)/ }).waitFor();
    await page.getByText("PIN or prompt on connect").waitFor();
    await shot("3-dashboard");
  });
  await step("a wrong PIN is refused, the right one connects", async () => {
    await page.getByRole("link", { name: /Connect \(Remote Control\)/ }).click();
    await until("security code", async () => /^\d{3} \d{3}$/.test(await page.getByTestId("security-code").innerText()));
    const go = page.getByRole("button", { name: "Authorize & Connect" });
    await until("ready", () => go.isEnabled());
    await page.waitForTimeout(1200);
    await shot("4-connect");
    await page.getByLabel("Enter Session Passcode").fill("999111");
    await go.click();
    await page.getByText("That PIN isn't right.").waitFor();
    await page.getByLabel("Enter Session Passcode").fill(PIN);
    await go.click();
    await page.getByTestId("remote-video").waitFor();
  });
  await step("live picture arrives over an encrypted direct connection", async () => {
    const video = page.getByTestId("remote-video");
    await until("frames", () => video.evaluate((v) => v.videoWidth >= 640 && v.getVideoPlaybackQuality().totalVideoFrames > 30));
    const line = await until("statistics", async () => { const t = await page.getByTestId("session-line").innerText(); return /\d+p @ [1-9]\d*fps/.test(t) && /Latency: \d+ms/.test(t) && t; });
    const route = await page.getByTestId("session-line").locator("[title]").getAttribute("title");
    console.log(`     ${line} (${route})`);
    assert.match(route, rig.relay ? /^Relayed/ : /^Direct P2P/);
    const hostMain = await rig.hostWindow(app, "#main");
    await until("the host's own window to show the active session", () => hostMain.evaluate(() => !!document.querySelector("section.card.live")));
  });
  await step("mouse and keyboard reach the host at the right place", async () => {
    const surface = page.getByTestId("surface");
    const target = await page.getByTestId("remote-video").evaluate((v) => {
      const r = v.getBoundingClientRect(), s = Math.min(r.width / v.videoWidth, r.height / v.videoHeight), w = v.videoWidth * s, h = v.videoHeight * s;
      return { x: r.left + (r.width - w) / 2 + w * 0.25, y: r.top + (r.height - h) / 2 + h * 0.75 };
    });
    await page.mouse.click(target.x, target.y);
    await page.mouse.wheel(0, 240);
    await surface.press("Control+Shift+KeyA");
    const events = await until("input", () => { const e = rig.inputs(); return e.some((x) => x.t === "key" && x.code === "ControlLeft" && !x.down) && e.some((x) => x.t === "wheel") && e; });
    const { width, height } = await app.evaluate(({ screen }) => { const d = screen.getPrimaryDisplay(); return process.platform === "win32" ? screen.dipToScreenRect(null, d.bounds) : d.bounds; });
    const click = events.find((e) => e.t === "button" && e.down);
    assert.ok(Math.abs(click.x - width * 0.25) < 5 && Math.abs(click.y - height * 0.75) < 5, JSON.stringify({ click, width, height }));
    assert.deepEqual(events.filter((e) => e.t === "key").map((e) => `${e.code}${e.down ? "+" : "-"}`), ["ControlLeft+", "ShiftLeft+", "KeyA+", "KeyA-", "ShiftLeft-", "ControlLeft-"]);
    assert.equal(events.filter((e) => e.t === "wheel").reduce((n, e) => n + e.dy, 0), 240);
  });
  await step("chat works both ways", async () => {
    await page.getByLabel("Message").fill("Connected now, applying update...");
    await button("Send").click();
    const ui = await rig.hostWindow(app, "#main");
    await ui.getByText("Connected now, applying update...").waitFor();
    await ui.getByLabel("Message").fill("Thanks, go ahead.");
    await ui.getByRole("button", { name: "Send" }).click();
    await page.getByText("Thanks, go ahead.").waitFor();
    await shot("5-desktop");
    await shot("host-3-session", ui);
  });
  await step("terminal runs a command and statistics arrive", async () => {
    await page.getByTestId("tool-terminal").click();
    await page.getByTestId("terminal").locator(".xterm-rows").waitFor();
    await until("prompt", async () => /PS |\$|#/.test(await page.getByTestId("terminal").innerText()));
    await page.getByTestId("command").fill("echo ('answer '+(6*7))");
    await page.getByTestId("command").press("Enter");
    await until("output", async () => /answer 42/.test(await page.getByTestId("terminal").innerText()));
    await page.getByRole("button", { name: "End Process" }).first().waitFor({ timeout: 20_000 });
    await page.waitForTimeout(6000); // A few samples, so the charts have something to draw.
    await shot("6-terminal");
  });
  await step("specifications and event logs load", async () => {
    await page.getByRole("tab", { name: "System Specs" }).click();
    await page.getByRole("heading", { name: "Processor" }).waitFor({ timeout: 20_000 });
    await page.getByRole("tab", { name: "Event Logs" }).click();
    await page.getByRole("cell").first().waitFor({ timeout: 25_000 });
  });
  await step("files copy both ways, byte for byte", async () => {
    const remoteDir = join(rig.dir, "remote-files");
    mkdirSync(remoteDir);
    const big = Buffer.alloc(24 * 1024 * 1024, (i) => i).map((_, i) => (i * 7919) % 251);
    const local = join(rig.dir, "build_v2.4.zip");
    writeFileSync(local, big);
    writeFileSync(join(remoteDir, "Release_Notes.txt"), "hello from the remote side");
    await page.getByRole("tab", { name: "File Transfer" }).click();
    const remote = page.getByRole("region", { name: "REMOTE COMPUTER" });
    await remote.getByText("Places").waitFor();
    await until("home folder", async () => (await remote.getByLabel("Folder path").inputValue()) !== "");
    await remote.getByLabel("Folder path").fill(remoteDir);
    await remote.getByLabel("Folder path").press("Enter");
    await remote.getByRole("row", { name: /Release_Notes/ }).waitFor();
    await page.getByTestId("upload-input").setInputFiles(local);
    await page.locator('[data-name="build_v2.4.zip"][data-state="done"]').last().waitFor({ state: "attached", timeout: 30_000 });
    assert.ok(readFileSync(join(remoteDir, "build_v2.4.zip")).equals(big));
    await remote.getByRole("row", { name: /build_v2/ }).waitFor();
    const [download] = await Promise.all([page.waitForEvent("download"), remote.getByRole("row", { name: /Release_Notes/ }).dblclick()]);
    assert.equal(readFileSync(await download.path(), "utf8"), "hello from the remote side");
    await page.getByTestId("upload-input").setInputFiles(local);
    await page.getByRole("button", { name: "Replace" }).last().waitFor();
    await shot("7-files");
  });
  await step("restarting the server doesn't interrupt a running session", async () => {
    serverDown = true;
    await rig.restartApi();
    await page.getByRole("tab", { name: "Desktop Control" }).click();
    const frames = () => page.getByTestId("remote-video").evaluate((v) => v.getVideoPlaybackQuality().totalVideoFrames);
    const before = await frames();
    await until("more frames", async () => (await frames()) > before + 10);
    // Host and browser both find their way back, and the server knows the session again.
    await until("the session to be listed again", () => page.evaluate((API) => fetch(API + "/api/devices", { credentials: "include" }).then((r) => r.json()).then((r) => r.devices[0].online && r.devices[0].activeSessions.length === 1), rig.publicApi), 15_000);
    serverDown = false;
  });
  await step("after the computer restarts, the page reconnects without asking for anything", async () => {
    await app.close();
    await page.getByRole("heading", { name: "Waiting for Workstation-Main to come back" }).waitFor();
    await shot("9-waiting");
    app = await startHost();
    const video = page.getByTestId("remote-video");
    await video.waitFor({ timeout: 25_000 });
    await until("the picture", () => video.evaluate((v) => v.getVideoPlaybackQuality().totalVideoFrames > 10));
  });
  await step("disconnecting ends it everywhere, and it's in the log", async () => {
    await page.getByTestId("disconnect").click();
    await page.getByRole("heading", { name: "Session ended" }).waitFor();
    // A page that locks up while tearing down looks fine until something asks it to do more.
    for (let i = 0; i < 8; i++) {
      await until(`the page to respond (check ${i})`, () => Promise.race([page.evaluate(() => true), new Promise((r) => setTimeout(r, 1500, false))]), 1600);
      await page.waitForTimeout(100);
    }
    await until("the host's own window to clear the session", async () => (await rig.hostWindow(app, "#main")).evaluate(() => !document.querySelector("section.card.live")));
    await page.goto(`${rig.web}/settings/security`);
    await page.getByRole("cell", { name: /Terminal Session/ }).waitFor();
    await page.getByRole("cell", { name: /File Transfer.*2 items: build_v2.4.zip, Release_Notes.txt/ }).waitFor();
    await page.getByRole("cell", { name: /Remote Control Started/ }).first().waitFor();
    await shot("8-security");
  });
  await step("without a PIN, the person at the computer decides, and codes match", async () => {
    await page.goto(`${rig.web}/dashboard`);
    await page.getByRole("link", { name: /Connect \(Remote Control\)/ }).click();
    const go = page.getByRole("button", { name: "Authorize & Connect" });
    await until("ready", () => go.isEnabled());
    await go.click();
    const prompt = await rig.hostWindow(app, "#prompt");
    await prompt.getByRole("button", { name: "Allow" }).waitFor();
    const code = await page.getByTestId("security-code").innerText();
    assert.equal(await prompt.locator(".big-code").innerText(), code);
    await prompt.getByLabel("File Transfer Access").uncheck();
    await shot("host-4-prompt", prompt);
    await prompt.getByRole("button", { name: "Allow" }).click();
    await page.getByTestId("tool-files").waitFor();
    assert.equal(await page.getByTestId("tool-files").isDisabled(), true, "a permission unticked at the computer is gone");
    await page.getByTestId("disconnect").click();
  });
  await step("a guest with an access code needs approval, and can be declined", async () => {
    const ui = await rig.hostWindow(app, "#main");
    await ui.getByRole("button", { name: "Create access code" }).click();
    const code = await ui.locator(".big-code").innerText();
    const guestContext = await rig.browser.newContext();
    await rig.relayOnly(guestContext);
    const guest = await guestContext.newPage();
    await guest.goto(rig.web);
    await guest.getByLabel("Join Session via Access Code").fill(code);
    await guest.getByRole("button", { name: "Connect", exact: true }).click();
    await guest.getByLabel("Your name").fill("Help Desk");
    await guest.getByRole("button", { name: "Connect", exact: true }).click();
    const ask = guest.getByRole("button", { name: "Ask to Connect" });
    await until("guest ready", () => ask.isEnabled());
    await ask.click();
    const prompt = await rig.hostWindow(app, "#prompt");
    await prompt.getByText("Used an access code, without an account").waitFor();
    await prompt.getByRole("button", { name: /Decline/ }).click();
    await guest.getByText("The request was declined at the computer.").waitFor();
  });
  await step("two-factor sign-in, and requiring it for remote control", async () => {
    await page.goto(`${rig.web}/settings/profile`);
    await button("Turn on").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Password", { exact: true }).fill("correct horse battery");
    await dialog.getByRole("button", { name: "Continue" }).click();
    const secret = await dialog.locator("code").innerText();
    const { totpAt, currentStep } = await import("../apps/api/src/lib/totp.ts");
    await dialog.getByLabel("6-digit code").fill(totpAt(secret, currentStep()));
    await dialog.getByRole("button", { name: "Turn on" }).click();
    await dialog.getByRole("button", { name: "I saved them" }).click();
    await page.getByText("Signing in takes your password and a code").waitFor();
    await page.goto(`${rig.web}/settings/security`);
    const strict = page.getByRole("switch", { name: /Strict Two-Factor/ });
    await strict.click();
    await until("the switch to stay on", async () => (await strict.getAttribute("aria-checked")) === "true");
    await page.getByLabel("Account menu").click();
    await button("Sign out").click();
    await page.waitForURL(`${rig.web}/`);
    await page.goto(`${rig.web}/login`);
    await page.getByLabel("Username").fill("david");
    await page.getByLabel("Password", { exact: true }).fill("correct horse battery");
    await button("Sign In to Dashboard").click();
    await page.getByLabel("Two-factor code").fill(totpAt(secret, currentStep() + 1)); // The current one was just used to enrol.
    await button("Verify").click();
    await page.getByRole("link", { name: /Connect \(Remote Control\)/ }).waitFor();
  });
  await step("removing the computer unpairs the host", async () => {
    await page.goto(`${rig.web}/dashboard`);
    await page.getByRole("button", { name: "Options for Workstation-Main" }).click();
    await page.getByRole("button", { name: "Remove computer" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove computer" }).click();
    await page.getByText("Add your first computer").waitFor();
    await (await rig.hostWindow(app, "#main")).getByRole("heading", { name: "Pair this computer" }).waitFor();
  });
  assert.deepEqual(problems, [], "no errors in the browser console");
} catch (err) {
  failed = true;
  console.error(`FAIL ${err.stack}`);
  await page?.screenshot({ path: join(output, "failure.png") }).catch(() => {});
  console.error(`audit log: ${await page?.evaluate((API) => fetch(API + "/api/audit", { credentials: "include" }).then((r) => r.json()).then((r) => r.events?.map((e) => `${e.createdAt} ${e.action}: ${e.detail.slice(0, 40)}`).join(" | ")), rig.publicApi).catch((e) => e.message)}`);
  for (const w of app?.windows() ?? []) console.error(`window ${w.url().split("/").at(-1)}: ${JSON.stringify(await w.evaluate(() => document.body.innerText).catch((e) => e.message))}`);
  console.error(`now ${new Date().toISOString()}, unanswered requests: ${JSON.stringify(rig.pending())}, page at ${page?.url()}, responsive: ${await Promise.race([page?.evaluate(() => document.readyState).catch((e) => e.message), new Promise((r) => setTimeout(r, 2000, "no"))])}`);
  console.error(`problems: ${problems.join("\n")}\n--- api\n${rig.log.api.slice(-1500)}\n--- web\n${rig.log.web.slice(-800)}\n--- host\n${(rig.log.host ?? "").slice(-2000)}`);
} finally {
  await rig.stop(app);
}
console.log(`${failed ? "FAILED" : "PASSED"} in ${((Date.now() - started) / 1000).toFixed(0)}s`);
process.exit(failed ? 1 : 0);
