import { createHash } from "node:crypto";
import { appendFileSync, existsSync, renameSync, statSync } from "node:fs";
import { connect, createServer } from "node:net";
import os from "node:os";
import { join } from "node:path";
import {
  app, BrowserWindow, desktopCapturer, dialog, ipcMain, Menu, nativeImage, Notification, powerMonitor, powerSaveBlocker, screen, session, shell, systemPreferences, Tray,
  type BrowserWindowConstructorOptions,
} from "electron";
import { digitsOnly, type HostInfo, type ServerToHost } from "@remotemorrow/protocol";
import type { FromEngine, ToEngine } from "./engine/messages.ts";
import { describe, UserError } from "./files.ts";
import { hashPin, Lockout, validPin, type Approval } from "./gate.ts";
import { Link } from "./link.ts";
import { createDriver } from "./native/input.ts";
import { DirectScreen } from "./native/direct-screen.ts";
import { ServiceInput } from "./native/service-input.ts";
import type { InputDriver } from "./native/types.ts";
import { Sessions } from "./sessions.ts";
import { Store } from "./store.ts";
import { LocalTools, type Tools, type ToolsLink } from "./tools.ts";
import { WorkerTools } from "./worker-tools.ts";
import type { UiAction, UiResult, UiState } from "./ui/state.ts";

// Development switches. A packaged app ignores all but the server address.
const dev = !app.isPackaged;
const argument = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
/**
 * Set by the Windows service, which starts this app with system rights in whichever session is on the screen.
 * The value names the pipe it uses to ask this app to quit.
 */
const SERVICE = argument("service");
const SERVER = ((SERVICE && argument("server")) || process.env.RM_SERVER || "https://remotedesk-production-355dda63.up.railway.app").replace(/\/$/, "");
/** The website people sign in to. Its API has an address of its own, except where someone runs both in one place. */
const SITE = SERVER.includes(".up.railway.app") || SERVER === "https://api.remotemorrow.com" ? "https://remotemorrow.com" : SERVER;
const TEST_PATTERN = dev && process.env.RM_TEST_PATTERN === "1";
const TEST_INPUT = dev ? process.env.RM_TEST_INPUT : undefined;
/** Takes the route meant for protected screens all the time, which tests it without needing one. */
const TEST_SECURE = dev && process.env.RM_TEST_SECURE === "1";
// Chromium's sandbox for its sound process doesn't start with system rights. That process handles only this computer's own
// sound: nothing a viewer sends ever reaches it.
if (SERVICE) app.commandLine.appendSwitch("disable-features", "AudioServiceSandbox");
if (dev && process.env.RM_USER_DATA) app.setPath("userData", process.env.RM_USER_DATA);
if (!SERVER.startsWith("https://") && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(SERVER)) throw new Error("RM_SERVER must use https");

/** The C# program with everything that needs Windows itself. In development it's wherever the build put it. */
const helperExe = dev ? join(import.meta.dirname, "../../service/dist/RemoteMorrow.Service.exe") : join(process.resourcesPath, "service", "RemoteMorrow.Service.exe");
/** Opening this pipe asks the running app to show its window. It carries no data, so anyone may. */
const showPipe = `\\\\.\\pipe\\RemoteMorrow.Show${dev ? `.${createHash("sha256").update(app.getPath("userData")).digest("hex").slice(0, 12)}` : ""}`;

const page = (name: string) => join(import.meta.dirname, name);
const asset = (name: string) => join(import.meta.dirname, "static", name);

if (process.platform === "win32" && !dev && !SERVICE) {
  // Started from the Start menu: the real app is already running as a service.
  const running = connect(showPipe);
  running.once("connect", () => app.exit(0));
  running.once("error", () => void app.whenReady().then(() => {
    dialog.showErrorBox("RemoteMorrow Host isn't running", "Its Windows service is stopped. Restart the computer, or start \"RemoteMorrow Host\" in Services. If that doesn't help, install it again.");
    app.exit(1);
  }));
} else if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.whenReady().then(start).catch((err: Error) => {
    // Without this a failed start leaves a process with no window and no explanation.
    dialog.showErrorBox("RemoteMorrow Host couldn't start", err.stack ?? String(err));
    app.exit(1);
  });
}

async function start(): Promise<void> {
  app.setAppUserModelId("com.remotemorrow.host");
  Menu.setApplicationMenu(null);
  if (SERVICE) keepLog();
  const store = new Store();
  const windows = process.platform === "win32" ? await import("./native/windows.ts") : null;
  let inputProblem: string | null = null;
  let onDesktop: (name: string) => void = () => {};
  const serviceInput = SERVICE ? new ServiceInput(helperExe, (name) => onDesktop(name)) : null;
  const driver = TEST_INPUT ? recordingDriver(TEST_INPUT) : serviceInput ?? await createDriver().catch((err: Error) => {
    console.error("Input control unavailable:", err);
    inputProblem = `Mouse and keyboard control isn't available on this computer: ${err.message}`;
    return noInput;
  });

  let online = false;
  let offerPin = false;
  let quitting = false;
  let accessCode: UiState["accessCode"] = null;
  const asks = new Map<string, { prompt: UiState["prompts"][number]; answer: (a: Approval) => void; window: BrowserWindow; timer: NodeJS.Timeout }>();

  const makeTools = (toolsLink: ToolsLink): Tools => (SERVICE
    ? new WorkerTools(toolsLink, [helperExe, "run-as-user", "--env", "ELECTRON_RUN_AS_NODE=1", "--", process.execPath, join(app.getAppPath(), "dist", "worker.cjs")])
    : new LocalTools(toolsLink, (path) => shell.trashItem(path)));
  /** One action on behalf of the signed-in person, outside any session. */
  const asUser = async (method: "system.action" | "url.open", params: object): Promise<void> => {
    const tools = makeTools({ send() {}, frame() {}, finished() {}, terminal() {} });
    await tools.call(method, params).catch((err) => console.error(`${method} failed:`, err)).finally(() => tools.close());
  };

  // ---- windows ---------------------------------------------------------------------------------

  const locked = (preload: string, extra: string[] = []): BrowserWindowConstructorOptions["webPreferences"] => ({
    preload: page(preload), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, backgroundThrottling: false, additionalArguments: extra,
  });
  app.on("web-contents-created", (_e, contents) => {
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (e) => e.preventDefault());
  });
  /** Only the main frame of a window opened here may use the interface's calls. Navigation is blocked above. */
  const uiWindows = new Set<number>();
  const trusted = (event: Electron.IpcMainInvokeEvent) => uiWindows.has(event.sender.id) && event.senderFrame === event.sender.mainFrame;
  function openUi(view: string, options: BrowserWindowConstructorOptions): BrowserWindow {
    const window = new BrowserWindow({ ...options, webPreferences: locked("preload.cjs") });
    const { id } = window.webContents;
    uiWindows.add(id);
    window.on("closed", () => uiWindows.delete(id));
    void window.loadFile(page("ui.html"), { hash: view });
    return window;
  }

  const engine = new BrowserWindow({ show: false, webPreferences: locked("preload-engine.cjs", TEST_PATTERN ? ["--rm-test-pattern"] : []) });
  const engineReady = new Promise<void>((resolve) => {
    ipcMain.on("engine", (event, message: FromEngine) => {
      if (event.sender !== engine.webContents) return;
      if (message.type === "ready") resolve();
      sessions.fromEngine(message);
    });
  });
  // Only the hidden window may capture. Which name Electron asks under depends on its version.
  const capture = (contents: Electron.WebContents | null, permission: string) => contents === engine.webContents && (permission === "display-capture" || permission === "media");
  session.defaultSession.setPermissionRequestHandler((contents, permission, allow) => allow(capture(contents, permission)));
  session.defaultSession.setPermissionCheckHandler((contents, permission) => capture(contents, permission));
  session.defaultSession.setDisplayMediaRequestHandler((_request, answer) => {
    void desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } }).then(([first]) => answer(first ? { video: first, audio: "loopback" } : {}));
  });
  const toEngine = (message: ToEngine) => {
    if (!engine.isDestroyed()) engine.webContents.send("engine", message);
  };
  engine.webContents.on("render-process-gone", () => {
    sessions.endAll("The host had a problem and restarted");
    void engine.loadFile(page("engine.html"));
  });

  let main: BrowserWindow | null = null;
  function showMain(): void {
    if (main) {
      if (main.isMinimized()) main.restore();
      main.show();
      return main.focus();
    }
    main = openUi("main", { width: 440, height: 720, minWidth: 400, minHeight: 560, title: "RemoteMorrow Host", backgroundColor: "#0f172a", icon: asset("icon.png"), autoHideMenuBar: true });
    // Closing the window leaves the host running in the tray, or the computer would become unreachable.
    main.on("close", (e) => {
      if (quitting) return;
      e.preventDefault();
      main?.hide();
    });
    main.on("closed", () => (main = null));
  }

  let banner: BrowserWindow | null = null;
  /** Whoever sits at this computer can always see that someone is connected, and end it. */
  function updateBanner(): void {
    const wanted = sessions.active.length > 0;
    if (!wanted) {
      banner?.destroy();
      banner = null;
      return;
    }
    if (banner) return;
    const { workArea } = screen.getPrimaryDisplay();
    const width = 520;
    banner = openUi("banner", {
      x: workArea.x + Math.round((workArea.width - width) / 2), y: workArea.y, width, height: 44, frame: false, transparent: true, resizable: false, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: true, focusable: false, hasShadow: false, show: false,
    });
    banner.setAlwaysOnTop(true, "screen-saver");
    banner.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    banner.on("close", (e) => {
      if (!quitting && sessions.active.length) e.preventDefault();
    });
    banner.once("ready-to-show", () => banner?.showInactive());
  }

  let awake: number | null = null;
  /** With the display off, many programs stop drawing and the computer may fall asleep under the viewer's hands. */
  function keepAwake(): void {
    const wanted = sessions.active.length > 0;
    if (wanted && awake === null) awake = powerSaveBlocker.start("prevent-display-sleep");
    if (!wanted && awake !== null) {
      powerSaveBlocker.stop(awake);
      awake = null;
    }
  }

  // ---- sessions --------------------------------------------------------------------------------

  const closeAsk = (sessionId: string, answer: Approval) => {
    const ask = asks.get(sessionId);
    if (!ask) return;
    asks.delete(sessionId);
    clearTimeout(ask.timer);
    ask.window.destroy();
    ask.answer(answer);
    publish();
  };

  const sessions = new Sessions({
    driver, toEngine, inputProblem,
    toServer: (message) => link.send(message),
    policy: () => store.data.policy,
    pinHash: () => store.data.pinHash,
    paused: () => store.data.paused,
    lockout: new Lockout(() => store.data.pinFailures, () => store.save()),
    lockScreen: () => void asUser("system.action", { action: "lock" }),
    directScreen: !TEST_PATTERN && process.platform === "win32" && existsSync(helperExe) ? (area, fps, onPixels) => new DirectScreen(helperExe, area, fps, onPixels) : null,
    monitorOn: () => !windows || windows.monitorOn(),
    secureAttention: serviceInput && (() => serviceInput.secureAttention()),
    tools: makeTools,
    ask: ({ seconds, ...prompt }) => new Promise((answer) => {
      const window = openUi(`prompt/${prompt.sessionId}`, { width: 460, height: 560, resizable: false, minimizable: false, maximizable: false, title: "Connection request", backgroundColor: "#0f172a", icon: asset("icon.png") });
      window.setAlwaysOnTop(true, "screen-saver");
      const none: Approval = { result: "timeout", permissions: prompt.permissions };
      asks.set(prompt.sessionId, {
        prompt: { ...prompt, deadline: Date.now() + seconds * 1000 }, answer, window, timer: setTimeout(() => closeAsk(prompt.sessionId, none), seconds * 1000),
      });
      window.on("closed", () => closeAsk(prompt.sessionId, { ...none, result: "deny" }));
      publish();
    }),
    cancelAsk: (sessionId) => closeAsk(sessionId, { result: "deny", permissions: asks.get(sessionId)!.prompt.permissions }),
    changed: () => {
      keepAwake();
      updateBanner();
      publish();
    },
    chatArrived: ({ by }) => {
      if (main?.isFocused()) return;
      if (SERVICE) return showMain(); // Windows doesn't show notifications from system processes.
      const note = new Notification({ title: `Message from ${by}`, body: "Open RemoteMorrow Host to read and reply." });
      note.on("click", showMain);
      note.show();
    },
    listDisplays: async () => {
      const displays = screen.getAllDisplays();
      const sources = TEST_PATTERN ? [] : await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } });
      const primary = screen.getPrimaryDisplay().id;
      return displays.map((d, i) => {
        // Input drivers work in physical pixels; Electron reports scaled ones.
        const bounds = process.platform === "win32" ? screen.dipToScreenRect(null, d.bounds) : process.platform === "linux"
          ? { x: d.bounds.x * d.scaleFactor, y: d.bounds.y * d.scaleFactor, width: d.bounds.width * d.scaleFactor, height: d.bounds.height * d.scaleFactor } : d.bounds;
        return {
          id: String(d.id), label: d.label || `Monitor ${i + 1}`, primary: d.id === primary, bounds,
          width: Math.round(d.bounds.width * d.scaleFactor), height: Math.round(d.bounds.height * d.scaleFactor),
          sourceId: sources.find((s) => s.display_id === String(d.id))?.id ?? sources[i]?.id ?? `screen:${d.id}:0`,
        };
      });
    },
  });

  // ---- server ----------------------------------------------------------------------------------

  const info = (): HostInfo => ({
    hostname: os.hostname(), os: process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux", osVersion: osName(), clientVersion: app.getVersion(),
    localIp: Object.values(os.networkInterfaces()).flat().find((n) => n && n.family === "IPv4" && !n.internal && !n.address.startsWith("169.254."))?.address ?? "", unattended: !!store.data.pinHash,
  });
  const reportStatus = () => link.send({ type: "status", info: info() });

  const link = new Link(SERVER, {
    status: (now) => {
      online = now;
      if (!now) accessCode = null;
      publish();
    },
    rejected: () => forget("This computer was removed from its RemoteMorrow account."),
    message: (m) => void onServer(m),
  });

  async function onServer(m: ServerToHost): Promise<void> {
    switch (m.type) {
      case "hello":
        store.save({ policy: m.policy, pairing: store.data.pairing && { ...store.data.pairing, name: m.device.name, owner: m.owner } });
        reportStatus();
        sessions.announceAll();
        break;
      case "policy": store.save({ policy: m.policy }); break;
      case "unattended.disable":
        store.save({ pinHash: null, pinFailures: {} });
        reportStatus();
        break;
      case "session.incoming":
        await engineReady;
        sessions.incoming(m);
        break;
      case "signal": return toEngine({ type: "signal", sessionId: m.sessionId, signal: m.signal });
      case "session.end": sessions.end(m.sessionId, m.reason); break;
      case "access-code": accessCode = { code: m.code, expiresAt: m.expiresAt }; break;
      case "access-code.cleared": accessCode = null; break;
      case "removed": return forget("This computer was removed from its RemoteMorrow account.");
    }
    publish();
  }

  function forget(reason: string): void {
    sessions.endAll(reason);
    link.stop();
    store.forget();
    accessCode = null;
    offerPin = false;
    if (!SERVICE) app.setLoginItemSettings({ openAtLogin: false });
    publish();
    showMain();
  }

  async function pair(code: string): Promise<void> {
    if (digitsOnly(code).length !== 9) throw new UserError("Enter the 9-digit code from the website.");
    const res = await fetch(`${SERVER}/api/host/pair`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, info: info() }), signal: AbortSignal.timeout(20_000),
    }).catch(() => {
      throw new UserError(`Can't reach ${new URL(SITE).host}. Check the internet connection.`);
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.token) throw new UserError(body?.error?.message ?? "Pairing failed. Please try again.");
    offerPin = !!body.setUpUnattended;
    store.save({ pairing: { token: body.token, deviceId: body.deviceId, publicId: body.publicId, name: body.name, owner: body.owner } });
    if (!dev && !SERVICE) app.setLoginItemSettings({ openAtLogin: true, args: ["--hidden"] });
    link.start(body.token);
  }

  // ---- interface -------------------------------------------------------------------------------

  const state = (): UiState => ({
    version: app.getVersion(), server: SITE, online, offerPin, accessCode, paused: store.data.paused, unattended: !!store.data.pinHash,
    paired: store.data.pairing && { name: store.data.pairing.name, publicId: store.data.pairing.publicId, owner: store.data.pairing.owner },
    launchAtLogin: !SERVICE && app.getLoginItemSettings({ args: ["--hidden"] }).openAtLogin, service: !!SERVICE, sessions: sessions.active, prompts: [...asks.values()].map((a) => a.prompt),
    permissions: process.platform === "darwin"
      ? { screen: systemPreferences.getMediaAccessStatus("screen") === "granted", accessibility: systemPreferences.isTrustedAccessibilityClient(false) } : null,
  });
  function publish(): void {
    const now = state();
    for (const w of BrowserWindow.getAllWindows()) if (w !== engine) w.webContents.send("ui:state", now);
    tray.setToolTip(now.sessions.length ? `RemoteMorrow: ${now.sessions.map((s) => s.by).join(", ")} connected` : `RemoteMorrow Host: ${!now.paired ? "not paired" : now.paused ? "paused" : now.online ? "online" : "offline"}`);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Open RemoteMorrow Host", click: showMain },
      ...(now.sessions.length ? [{ label: "Disconnect everyone", click: () => sessions.endAll("Ended at the computer") }] : []),
      { label: "Pause connections", type: "checkbox" as const, checked: now.paused, enabled: !!now.paired, click: () => void act({ type: "pause", on: !now.paused }) },
      { type: "separator" }, { label: "Quit", click: () => app.quit() },
    ]));
  }

  async function act(action: UiAction): Promise<void> {
    switch (action.type) {
      case "pair": return pair(action.code);
      case "unpair":
        link.send({ type: "unpair" });
        return forget("This computer was unpaired");
      case "pin.set":
        if (!validPin(action.pin)) throw new UserError("Use 6 to 12 digits that aren't all the same or in sequence.");
        store.save({ pinHash: await hashPin(action.pin), pinFailures: {} });
        offerPin = false;
        return reportStatus();
      case "pin.clear":
        store.save({ pinHash: null, pinFailures: {} });
        return reportStatus();
      case "pin.skip": offerPin = false; return;
      case "pause":
        store.save({ paused: action.on });
        if (action.on) sessions.endAll("Paused at the computer");
        return;
      case "login": return app.setLoginItemSettings({ openAtLogin: action.on, args: ["--hidden"] });
      case "code.create": return link.send({ type: "access-code.create" });
      case "code.revoke": return link.send({ type: "access-code.revoke" });
      case "answer": return closeAsk(action.sessionId, { result: action.allow ? "allow" : "deny", permissions: action.permissions });
      case "end": return sessions.end(action.sessionId, "Ended at the computer");
      case "chat": return sessions.chat(action.sessionId, action.text.trim().slice(0, 2000), os.hostname());
      case "open":
        if (action.what === "main") return showMain();
        // A browser started from here would run with system rights.
        if (action.what === "website") return SERVICE ? asUser("url.open", { url: SITE }) : shell.openExternal(SITE);
        return shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${action.what === "screen-settings" ? "Privacy_ScreenCapture" : "Privacy_Accessibility"}`);
    }
  }

  ipcMain.handle("ui:state", (event) => (trusted(event) ? state() : null));
  ipcMain.handle("ui:act", async (event, action: UiAction): Promise<UiResult> => {
    if (!trusted(event)) return { ok: false, error: "Not allowed" };
    try {
      await act(action);
      publish();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: describe(err) };
    }
  });

  const createTray = () => {
    const icon = new Tray(nativeImage.createFromPath(asset("tray.png")));
    icon.on("click", showMain);
    return icon;
  };
  let tray = createTray();
  // The taskbar appears only after signing in, and doesn't tell system processes about it.
  onDesktop = (name) => {
    console.error("Desktop now showing:", name);
    sessions.secureDesktop(name !== "Default" || TEST_SECURE);
    if (name !== "Default") return;
    setTimeout(() => {
      tray.destroy();
      tray = createTray();
      publish();
    }, 4000);
  };
  app.on("second-instance", showMain);
  app.on("activate", showMain);
  app.on("window-all-closed", () => {}); // Stay in the tray.
  app.on("before-quit", (event) => {
    if (quitting) return;
    quitting = true;
    if (!sessions.active.length) return;
    // Viewers hear that it will be back, and the log its last entries, before everything goes.
    event.preventDefault();
    sessions.endAll("The computer is restarting or its host app was closed", true);
    setTimeout(() => app.quit(), 700);
  });
  if (process.platform === "win32") createServer((asked) => { asked.on("error", () => {}).end(); showMain(); }).on("error", (err) => console.error("show pipe:", err)).listen(showPipe);
  if (SERVICE && SERVICE !== "none") {
    const service = connect(`\\\\.\\pipe\\${SERVICE}`);
    service.on("data", () => app.quit());
    service.on("error", () => app.quit());
    service.on("close", () => app.quit());
  }
  powerMonitor.on("resume", () => link.reconnect());

  void engine.loadFile(page("engine.html"));
  if (store.data.pairing) link.start(store.data.pairing.token);
  publish();
  // A service starts long before anyone is there to look. It shows itself when asked.
  if (!SERVICE && (!process.argv.includes("--hidden") || !store.data.pairing)) showMain();
}

/** A service has no console. Its messages go to a file only administrators can read. */
function keepLog(): void {
  const file = join(app.getPath("userData"), "host.log");
  try {
    if (statSync(file).size > 1_000_000) renameSync(file, `${file}.old`);
  } catch {
    // First start.
  }
  const original = console.error;
  console.error = (...parts: unknown[]) => {
    original(...parts);
    const text = parts.map((x) => (x instanceof Error ? (x.stack ?? x.message) : String(x))).join(" ");
    try {
      appendFileSync(file, `${new Date().toISOString()} ${text}\n`);
    } catch {
      // Not worth stopping for.
    }
  };
}

function osName(): string {
  if (process.platform === "win32") return (os.version() || "Windows").replace(/^Microsoft /, "");
  if (process.platform === "darwin") return `macOS ${process.getSystemVersion()}`;
  return `Linux ${os.release()}`.slice(0, 120);
}

/** Keeps the screen, files and terminal usable where the system offers no way to inject input. */
const noInput: InputDriver = { move() {}, button() {}, wheel() {}, key() {}, text() {}, wake() {}, block() { throw new UserError("Blocking local input isn't available on this computer."); } };

/** Lets automated tests check what would be typed and clicked without touching the real desktop. */
function recordingDriver(path: string): InputDriver {
  const log = (entry: object) => appendFileSync(path, `${JSON.stringify(entry)}\n`);
  return {
    move: (p) => log({ t: "move", ...p }), button: (p, button, down) => log({ t: "button", ...p, button, down }), wheel: (dx, dy) => log({ t: "wheel", dx, dy }),
    key: (code, down) => log({ t: "key", code, down }), text: (text) => log({ t: "text", text }), wake: () => log({ t: "wake" }), block: (on) => log({ t: "block", on }),
  };
}
