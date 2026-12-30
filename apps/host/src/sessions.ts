import { clipboard, screen, systemPreferences } from "electron";
import {
  ControllerMessage, decodeBinaryMove, formatDuration, InputMessage, MessageJoiner, Rpc, splitMessage, TerminalMessage, type AuditAction, type ClipboardDirection, type DisplayInfo,
  type HostMessage, type HostToServer, type Permissions, type PointerShape, type Policy, type Requester, type RpcMethod, type RpcParams, type ServerToHost,
  hostPerf,
} from "@remotemorrow/protocol";
import type { FromEngine, ToEngine } from "./engine/messages.ts";
import { describe, UserError } from "./files.ts";
import { decide, type GateDeps } from "./gate.ts";
import { InputController, type Rect } from "./native/input.ts";
import type { DirectScreen, PointerNews, ScreenEvents } from "./native/direct-screen.ts";
import type { InputDriver } from "./native/types.ts";
import { StatsSampler, systemAction } from "./system.ts";
import type { ToolMethod, Tools, ToolsLink } from "./tools.ts";

const LOST_AFTER = 45_000;
const CLIPBOARD_EVERY = 800;
const CLIPBOARD_MAX = 1_000_000;
/** The same marker on macOS and Linux. Windows has no MIME type for it, so it is checked natively. */
const SECRET_TYPES = ["org.nspasteboard.ConcealedType", "x-kde-passwordManagerHint"].map((f) => `electron application/osclipboard;format="${f}"`);

async function readClipboard(): Promise<string | null> {
  const secret = process.platform === "win32"
    ? (await import("./native/windows.ts")).clipboardIsSecret()
    : (await Promise.all(SECRET_TYPES.map((t) => clipboard.has(t).catch(() => false)))).some(Boolean);
  return secret ? null : clipboard.readText().catch(() => null);
}

type Display = DisplayInfo & { bounds: Rect; sourceId: string };
export interface ChatLine { from: string; text: string; mine: boolean }
export interface SessionView { id: string; by: string; username: string | null; since: number; permissions: Permissions; recording: boolean; chat: ChatLine[] }
export interface AskInput { sessionId: string; requester: Requester; code: string; permissions: Permissions; seconds: number }

export interface SessionDeps extends Omit<GateDeps, "ask"> {
  driver: InputDriver;
  /** Why the viewer can't use mouse and keyboard, if so. */
  inputProblem: string | null;
  /** Present when running as a Windows service: Ctrl+Alt+Del works, and so do the lock and sign-in screens. */
  secureAttention: (() => void) | null;
  /** Pictures from outside the engine: sooner than its own, and also of protected screens. Null where they can't be had. */
  directScreen: ((area: Rect, fps: number, on: ScreenEvents) => DirectScreen) | null;
  /** Files, terminal and programs, with the rights of whoever is signed in. */
  tools(link: ToolsLink): Tools;
  toEngine(message: ToEngine): void;
  toServer(message: HostToServer): void;
  listDisplays(): Promise<Display[]>;
  ask(input: AskInput): ReturnType<GateDeps["ask"]>;
  /** The viewer gave up or vanished while the question was on screen. */
  cancelAsk(sessionId: string): void;
  changed(): void;
  chatArrived(session: SessionView): void;
}

class Session {
  readonly id: string;
  readonly requester: Requester;
  readonly allowed: Permissions;
  code = "";
  state: "waiting" | "deciding" | "active" | "ended" = "waiting";
  granted: Permissions | null = null;
  since = 0;
  chat: ChatLine[] = [];
  recording = false;
  #deps: SessionDeps;
  #end: (reason: string) => void;
  #joiner = new MessageJoiner();
  #display: Display | null = null;
  #displays: Display[] = [];
  #media = { audio: false, quality: "auto" as "auto" | "sharp" | "smooth" };
  #input: InputController;
  #tools: Tools;
  #terminal: { shell: string; since: number } | null = null;
  #copied: { names: string[]; startedAt: number; timer?: NodeJS.Timeout } = { names: [], startedAt: 0 };
  #lastActivity = Date.now();
  #lost: NodeJS.Timeout | null = null;
  #clipboardSeen: string | null = null;
  bytes = 0;
  rttMs: number | null = null;
  static #stats = new StatsSampler();
  static #blocking = new Set<string>();
  /** An administrator prompt, or the lock or sign-in screen, is showing. */
  static secure = false;
  #directScreen: { screen: DirectScreen; key: string } | null = null;
  /** The helper for that doesn't work here, so the engine's own capture has to do. */
  #directFailed = false;
  /** The viewer draws the pointer itself. `shape` is what it looks like, if known. */
  #pointer: { local: boolean; shape: PointerShape | null } = { local: false, shape: null };

  constructor(message: Extract<ServerToHost, { type: "session.incoming" }>, deps: SessionDeps, end: (reason: string) => void) {
    this.id = message.sessionId;
    this.requester = message.requester;
    this.allowed = message.allowed;
    this.#deps = deps;
    this.#end = end;
    this.#input = new InputController(deps.driver, () => this.#display?.bounds ?? { x: 0, y: 0, width: 1, height: 1 });
    this.#tools = deps.tools({
      send: (m) => this.send(m),
      frame: (data) => deps.toEngine({ type: "send", sessionId: this.id, channel: "files", data }),
      finished: (name) => this.#copiedFile(name),
      terminal: (m) => deps.toEngine({ type: "send", sessionId: this.id, channel: "terminal", data: JSON.stringify(m) }),
    });
  }

  get view(): SessionView {
    return { id: this.id, by: this.requester.name, username: this.requester.username, since: this.since, permissions: this.granted!, recording: this.recording, chat: this.chat };
  }
  send(message: HostMessage): void {
    for (const part of splitMessage(JSON.stringify(message))) this.#deps.toEngine({ type: "send", sessionId: this.id, channel: "control", data: part });
  }
  audit(action: AuditAction, detail: string, options: { durationMs?: number; ok?: boolean } = {}): void {
    this.#deps.toServer({ type: "audit", sessionId: this.id, action, detail: detail.slice(0, 500), durationMs: options.durationMs, ok: options.ok ?? true });
  }

  // ---- messages from the viewer ------------------------------------------------------------

  async receive(channel: string, data: string | ArrayBuffer): Promise<void> {
    if (channel === "control" && typeof data === "string") {
      const json = this.#joiner.push(data);
      if (json !== null) await this.#control(ControllerMessage.parse(JSON.parse(json)));
      return;
    }
    // Every other channel is closed until access is granted, and then only for what was granted.
    const p = this.granted;
    if (this.state !== "active" || !p) return;
    this.#lastActivity = Date.now();
    if (channel === "input" || channel === "pointer") {
      if (!p.control) return;
      const t0 = performance.now();
      const message: InputMessage | null = data instanceof ArrayBuffer ? decodeBinaryMove(data) : (JSON.parse(data) as InputMessage);
      if (!message) return;
      hostPerf.mark("input.parse", performance.now() - t0);
      if (message.t === "smooth_click") return void this.#smoothClick(message.x, message.y, message.button, message.seq);
      if (message.t === "smooth_cancel") return void this.#smoothCancelAndReport();
      if (message.t === "move" || message.t === "button") this.#input.cancelSmooth();
      this.#input.handle(message);
      hostPerf.mark("input.total", performance.now() - t0);
      if (message.t === "move" || message.t === "button") this.#showPointer(false);
    } else if (channel === "files") {
      if (p.files && typeof data !== "string") this.#tools.chunk(data);
    } else if (channel === "terminal") {
      if (p.system && typeof data === "string") this.#tools.terminal(TerminalMessage.parse(JSON.parse(data)));
    }
  }

  async #control(m: ControllerMessage): Promise<void> {
    if (m.t === "ping") return this.send({ t: "pong", at: m.at });
    if (m.t === "bye") return this.#end("Disconnected by the viewer");
    if (m.t === "auth") return this.#authorize(m.permissions, m.pin);
    const p = this.granted;
    if (this.state !== "active" || !p) return;
    // Calls the page repeats by itself don't mean anyone is there.
    if (!(m.t === "rpc" && (m.method === "stats.get" || m.method === "process.list"))) this.#lastActivity = Date.now();
    switch (m.t) {
      case "rpc": return this.#rpc(m.id, m.method, m.params);
      case "chat":
        this.chat.push({ from: this.requester.name, text: m.text, mine: false });
        this.#deps.changed();
        return this.#deps.chatArrived(this.view);
      case "clipboard":
        if (!this.#clipboardAllows("to_remote")) return;
        this.#clipboardSeen = m.text;
        return clipboard.writeText(m.text);
      default:
        if (p.files) this.#tools.transfer(m);
    }
  }

  async #authorize(wanted: Permissions, pin: string | undefined): Promise<void> {
    if (this.state !== "waiting") return;
    this.state = "deciding";
    const decision = await decide(
      { ...this.#deps, ask: (permissions, seconds) => this.#deps.ask({ sessionId: this.id, requester: this.requester, code: this.code, permissions, seconds }) },
      { requester: this.requester, allowed: this.allowed, wanted, pin }, (timeoutSeconds) => this.send({ t: "auth.pending", timeoutSeconds }),
    );
    if ((this.state as string) === "ended") return;
    if (!decision.ok) {
      this.state = "waiting";
      this.send({ t: "auth.denied", reason: decision.reason, message: decision.message, retry: decision.retry });
      this.#deps.toServer({ type: "session.state", sessionId: this.id, state: "denied", reason: decision.message });
      if (!decision.retry) setTimeout(() => this.#end(decision.message), 500);
      return;
    }
    this.#displays = await this.#deps.listDisplays();
    this.#display = this.#displays.find((d) => d.primary) ?? this.#displays[0] ?? null;
    // Whatever is already on the clipboard predates the session, so it stays here.
    this.#clipboardSeen = await readClipboard();
    if ((this.state as string) === "ended") return;
    this.granted = decision.permissions;
    this.state = "active";
    this.since = this.#lastActivity = Date.now();
    this.#media.audio = decision.permissions.audio && process.platform === "win32";
    this.send({
      t: "auth.granted", permissions: decision.permissions, displays: this.#publicDisplays(), displayId: this.#display?.id ?? "",
      clipboard: this.#clipboardMode(), warnings: this.#warnings(), signInScreen: !!this.#deps.secureAttention,
    });
    try {
      this.#deps.driver.wake();
    } catch (err) {
      console.error("Waking the display failed:", err);
    }
    this.announce(decision.how);
    if (Session.secure) this.send({ t: "secure", on: true });
    this.#applyMedia();
    this.#deps.changed();
  }

  /** Also sent after reconnecting, so the server knows this session is still running. */
  announce(how?: string): void {
    if (this.state === "active") this.#deps.toServer({ type: "session.state", sessionId: this.id, state: "active", reason: how });
  }

  #warnings(): string[] {
    const out: string[] = [];
    if (!this.#displays.length) out.push("The remote computer has no screen to show.");
    if (this.#deps.inputProblem && this.granted?.control) out.push(this.#deps.inputProblem);
    if (process.platform === "darwin") {
      if (systemPreferences.getMediaAccessStatus("screen") !== "granted") out.push("macOS hasn't allowed Morrow to record the screen. Allow it in Privacy & Security on that Mac.");
      if (!systemPreferences.isTrustedAccessibilityClient(false)) out.push("macOS hasn't allowed Morrow to control the mouse and keyboard. Allow it under Accessibility on that Mac.");
    }
    if (process.platform === "linux" && process.env.XDG_SESSION_TYPE === "wayland") out.push("This computer uses Wayland, which blocks remote mouse and keyboard control. Sign in with an X11 session instead.");
    if (this.granted?.audio && process.platform !== "win32") out.push("Remote sound is only available from Windows computers.");
    return out;
  }

  // ---- screen ------------------------------------------------------------------------------

  #publicDisplays(): DisplayInfo[] {
    return this.#displays.map(({ bounds: _, sourceId: __, ...d }) => d);
  }
  #applyMedia(): void {
    const d = this.#display, fps = this.#media.quality === "sharp" ? 30 : 60;
    const pushed = !!d && !!this.#deps.directScreen && (Session.secure || !this.#directFailed);
    const key = pushed ? JSON.stringify([d.bounds, fps]) : null;
    if (this.#directScreen?.key !== key) {
      this.#directScreen?.screen.stop();
      this.#pointer.shape = null;
      this.#directScreen = key === null ? null : { key, screen: this.#deps.directScreen!(d!.bounds, fps, {
        pixels: (pixels) => this.#deps.toEngine({ type: "pixels", sessionId: this.id, pixels }),
        pointer: (news) => this.#pointerMoved(news),
        failed: () => {
          console.error("Direct capture doesn't work here. Using the engine's own.");
          this.#directFailed = true;
          this.#directScreen = null; // On a protected screen there's no other way, so this starts it afresh.
          this.#applyMedia();
        },
      }) };
      this.#showPointer(!this.#pointer.local);
      this.#sendPointer();
    }
    this.#deps.toEngine({ type: "media", sessionId: this.id, source: d && { id: d.sourceId, width: Math.round(d.bounds.width), height: Math.round(d.bounds.height), pushed }, ...this.#media });
  }
  /** Windows may cut the engine's capture off when it switches desktops, for example to an administrator prompt. */
  desktopChanged(): void {
    if (this.state !== "active") return;
    this.send({ t: "secure", on: Session.secure });
    this.#applyMedia();
  }

  #showPointer(inPicture: boolean): void {
    this.#directScreen?.screen.drawPointer(inPicture || !this.#pointer.local);
  }

  async #smoothClick(x: number, y: number, button: "left" | "middle" | "right" | "back" | "forward", seq: number): Promise<void> {
    this.#showPointer(false);
    const result = await this.#input.smoothClick(x, y, button);
    if (this.state !== "active") return;
    this.send({ t: "cursor.pos", x: result.pos.x, y: result.pos.y });
    if (result.done) this.send({ t: "smooth_click.done", seq });
  }
  #smoothCancelAndReport(): void {
    const pos = this.#input.cancelSmooth();
    if (this.state === "active") this.send({ t: "cursor.pos", x: pos.x, y: pos.y });
  }
  #sendPointer(): void {
    if (this.#pointer.local) this.send({ t: "cursor", shape: this.#pointer.shape });
  }
  #pointerMoved(news: PointerNews): void {
    if ("css" in news || "image" in news) {
      const { x: _, y: __, ...shape } = news;
      this.#pointer.shape = shape;
      this.#sendPointer();
    }
    // Someone at the computer, or a program, moved it. The viewer should see that, until moving it again.
    const last = this.#input.last, b = this.#display?.bounds;
    if (b && (!last || (Date.now() - last.at > 300 && Math.hypot(b.x + news.x - last.x, b.y + news.y - last.y) > 2))) this.#showPointer(true);
  }
  mediaEnded(): void {
    if (this.state === "active") setTimeout(() => this.state === "active" && this.#applyMedia(), 500);
  }
  async displaysChanged(): Promise<void> {
    if (this.state !== "active") return;
    this.#displays = await this.#deps.listDisplays();
    this.#display = this.#displays.find((d) => d.id === this.#display?.id) ?? this.#displays.find((d) => d.primary) ?? this.#displays[0] ?? null;
    this.#input.release();
    this.send({ t: "displays", displays: this.#publicDisplays(), displayId: this.#display?.id ?? "" });
    this.#applyMedia();
  }

  // ---- calls -------------------------------------------------------------------------------

  async #rpc(id: number, method: string, raw: unknown): Promise<void> {
    try {
      if (!Object.hasOwn(Rpc, method)) throw new UserError("This host app is too old for that. Update it and try again.");
      const spec = Rpc[method as RpcMethod];
      if (spec.permission && !this.granted![spec.permission]) throw new UserError("You don't have permission to do that on this computer.");
      const parsed = spec.params.safeParse(raw ?? undefined);
      if (!parsed.success) throw new UserError("That request wasn't valid.");
      this.send({ t: "rpc.result", id, result: await this.#call(method as RpcMethod, parsed.data) });
    } catch (err) {
      this.send({ t: "rpc.error", id, error: describe(err) });
    }
  }

  async #call(method: RpcMethod, params: unknown): Promise<unknown> {
    const p = <M extends RpcMethod>(_: M) => params as RpcParams<M> & object;
    switch (method) {
      case "display.select": {
        const next = this.#displays.find((d) => d.id === p("display.select").id);
        if (!next) throw new UserError("That monitor is no longer connected.");
        this.#input.release();
        this.#display = next;
        this.#applyMedia();
        return null;
      }
      case "quality.set":
        this.#media.quality = p("quality.set").mode;
        this.#applyMedia();
        return null;
      case "audio.set":
        if (process.platform !== "win32") throw new UserError("Remote sound is only available from Windows computers.");
        this.#media.audio = p("audio.set").enabled;
        this.#applyMedia();
        return null;
      case "pointer.local":
        this.#pointer.local = p("pointer.local").enabled;
        this.#showPointer(!this.#pointer.local);
        this.#sendPointer();
        return null;
      case "input.block": {
        const { enabled } = p("input.block");
        this.#blockInput(enabled);
        this.audit("system_action", enabled ? "Local input blocked" : "Local input unblocked");
        return null;
      }
      case "recording.notify":
        this.recording = p("recording.notify").active;
        this.audit("system_action", this.recording ? "Viewer started recording" : "Viewer stopped recording");
        this.#deps.changed();
        return null;
      case "stats.get": return Session.#stats.get();
      case "process.end":
        this.audit("process_ended", String(await this.#tools.call(method, params)));
        return null;
      case "process.restart":
        this.audit("process_ended", `${await this.#tools.call(method, params)} (restarted)`);
        return null;
      case "system.action": {
        const { action } = p("system.action");
        this.audit("system_action", action.replaceAll("_", " "));
        if (action === "secure_attention") {
          if (!this.#deps.secureAttention) throw new UserError("Ctrl+Alt+Del only works on Windows computers that run the platform service.");
          this.#deps.secureAttention();
          return { message: "Sent Ctrl+Alt+Del." };
        }
        // These two work without anybody being signed in. The rest belongs to that person's session.
        return action === "restart" || action === "safe_mode" ? systemAction(action) : this.#tools.call(method, params);
      }
      case "terminal.open": {
        const result = (await this.#tools.call(method, params)) as { shell: string };
        this.#terminal ??= { shell: String(result.shell), since: Date.now() };
        return result;
      }
      case "terminal.elevated":
        this.audit("system_action", `Administrator command requested: ${p("terminal.elevated").command}`);
        return this.#tools.call(method, params);
      case "fs.delete":
        this.audit("file_transfer", `Moved to the recycle bin: ${await this.#tools.call(method, params)}`);
        return null;
      default: return (await this.#tools.call(method satisfies ToolMethod, params)) ?? null;
    }
  }

  #blockInput(on: boolean): void {
    const blocking = Session.#blocking;
    if (on && !blocking.size) this.#deps.driver.block(true);
    if (on) blocking.add(this.id);
    else if (blocking.delete(this.id) && !blocking.size) this.#deps.driver.block(false);
  }

  /** Files copied close together become one audit entry, listing them all. */
  #copiedFile(name: string): void {
    const c = this.#copied;
    if (!c.names.length) c.startedAt = Date.now();
    c.names.push(name);
    clearTimeout(c.timer);
    if (c.names.length >= 100) this.#flushCopied();
    else c.timer = setTimeout(() => this.#flushCopied(), 10_000);
  }
  #flushCopied(): void {
    const { names, startedAt, timer } = this.#copied;
    clearTimeout(timer);
    this.#copied = { names: [], startedAt: 0 };
    if (names.length) this.audit("file_transfer", `${names.length} item${names.length > 1 ? "s" : ""}: ${names.join(", ")}`, { durationMs: Date.now() - startedAt });
  }

  // ---- clipboard ---------------------------------------------------------------------------

  #clipboardMode(): ClipboardDirection | "off" {
    const policy = this.#deps.policy();
    return this.granted?.clipboard && policy.clipboardSync ? policy.clipboardDirection : "off";
  }
  #clipboardAllows(direction: "to_remote" | "from_remote"): boolean {
    const mode = this.#clipboardMode();
    return mode === "bidirectional" || mode === direction;
  }
  shareClipboard(text: string): void {
    if (this.state !== "active" || text === this.#clipboardSeen) return;
    this.#clipboardSeen = text;
    if (text && this.#clipboardAllows("from_remote")) this.send({ t: "clipboard", text });
  }

  // ---- life cycle --------------------------------------------------------------------------

  connection(state: "connected" | "interrupted" | "failed"): void {
    if (state === "connected") {
      if (this.#lost) clearTimeout(this.#lost);
      this.#lost = null;
      return;
    }
    this.#input.release();
    // The viewer restarts the connection if it can. Until then, nothing may stay pressed or blocked.
    this.#lost ??= setTimeout(() => this.#end("The connection was lost"), LOST_AFTER);
  }
  idleFor = () => (this.state === "active" ? Date.now() - this.#lastActivity : 0);

  close(reason: string, retry = false): void {
    if (this.state === "ended") return;
    if (this.state === "deciding") this.#deps.cancelAsk(this.id);
    const wasActive = this.state === "active";
    this.state = "ended";
    this.#directScreen?.screen.stop();
    if (this.#lost) clearTimeout(this.#lost);
    this.#input.release();
    this.#blockInput(false);
    void this.#tools.close();
    this.#flushCopied();
    if (this.#terminal) this.audit("terminal", this.#terminal.shell, { durationMs: Date.now() - this.#terminal.since });
    this.send({ t: "bye", reason, retry });
    this.#deps.toEngine({ type: "close", sessionId: this.id });
    this.#deps.toServer({ type: "session.state", sessionId: this.id, state: "ended", reason: reason.slice(0, 200), bytes: this.bytes, retry });
    if (wasActive) this.#deps.changed();
  }
}

export class Sessions {
  #deps: SessionDeps;
  #sessions = new Map<string, Session>();
  #clipboardTimer: NodeJS.Timeout | null = null;
  #clipboardText: string | null = null;

  constructor(deps: SessionDeps) {
    this.#deps = { ...deps, changed: () => this.#changed(deps.changed) };
    setInterval(() => this.#checkIdle(), 5000).unref();
    let settle: NodeJS.Timeout | undefined;
    const displaysChanged = () => {
      clearTimeout(settle);
      // Windows reports several steps while monitors rearrange. Act once it's done.
      settle = setTimeout(() => this.#sessions.forEach((s) => void s.displaysChanged()), 500);
    };
    screen.on("display-added", displaysChanged);
    screen.on("display-removed", displaysChanged);
    screen.on("display-metrics-changed", displaysChanged);
  }

  /** Windows switched between the normal desktop and one of its protected screens. */
  secureDesktop(secure: boolean): void {
    if (Session.secure === secure) return;
    Session.secure = secure;
    this.#sessions.forEach((s) => s.desktopChanged());
  }
  get active(): SessionView[] {
    return [...this.#sessions.values()].filter((s) => s.state === "active").map((s) => s.view);
  }

  #changed(notify: () => void): void {
    const sharing = this.active.some((s) => s.permissions.clipboard);
    if (sharing && !this.#clipboardTimer) this.#clipboardTimer = setInterval(() => void this.#pollClipboard(), CLIPBOARD_EVERY);
    if (!sharing && this.#clipboardTimer) {
      clearInterval(this.#clipboardTimer);
      this.#clipboardTimer = null;
    }
    notify();
  }
  async #pollClipboard(): Promise<void> {
    const text = await readClipboard();
    if (text === null || text === this.#clipboardText || text.length > CLIPBOARD_MAX) return;
    this.#clipboardText = text;
    for (const s of this.#sessions.values()) s.shareClipboard(text);
  }
  #checkIdle(): void {
    const policy = this.#deps.policy();
    if (!policy.inactivityTimeout) return;
    const limit = policy.inactivityMinutes * 60_000;
    for (const s of this.#sessions.values()) if (s.idleFor() > limit) this.end(s.id, `Ended after ${formatDuration(limit)} without activity`);
  }

  incoming(message: Extract<ServerToHost, { type: "session.incoming" }>): void {
    this.#sessions.set(message.sessionId, new Session(message, this.#deps, (reason) => this.end(message.sessionId, reason)));
    this.#deps.toEngine({ type: "start", sessionId: message.sessionId, iceServers: message.iceServers });
  }
  end(id: string, reason: string, retry = false): void {
    const session = this.#sessions.get(id);
    this.#sessions.delete(id);
    session?.close(reason, retry);
  }
  endAll(reason: string, retry = false): void {
    for (const id of [...this.#sessions.keys()]) this.end(id, reason, retry);
  }
  /** Tells a reconnected server which sessions kept running without it. */
  announceAll(): void {
    this.#sessions.forEach((s) => s.announce());
  }
  chat(id: string, text: string, from: string): void {
    const s = this.#sessions.get(id);
    if (s?.state !== "active") return;
    s.chat.push({ from, text, mine: true });
    s.send({ t: "chat", text, from });
    this.#deps.changed();
  }

  fromEngine(m: FromEngine): void {
    if (m.type === "ready") return;
    const session = this.#sessions.get(m.sessionId);
    if (!session) return;
    switch (m.type) {
      case "signal": return this.#deps.toServer({ type: "signal", sessionId: m.sessionId, signal: m.signal });
      case "code": return void (session.code = m.code);
      case "bytes": return void (session.bytes = m.bytes);
      case "state": return session.connection(m.state);
      case "media-ended": return session.mediaEnded();
      case "message": return void session.receive(m.channel, m.data).catch((err: Error) => {
        console.error(`Session ${m.sessionId} stopped by a ${m.channel} message:`, err);
        const invalid = err.name === "ZodError" || err instanceof SyntaxError;
        this.end(m.sessionId, invalid ? "The viewer sent something this host app doesn't understand" : "The host app had an internal error");
      });
      case "rtt": return void (session.rttMs = m.rttMs);
      case "error":
        if (session.state === "active") {
          console.error(`Session ${m.sessionId}: ${m.message}`);
          session.send({ t: "warning", text: `Problem on the remote computer: ${m.message}` });
        }
        else this.end(m.sessionId, m.message);
    }
  }
}
