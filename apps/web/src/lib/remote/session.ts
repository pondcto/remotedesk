import {
  CHANNELS, commitment, encodeBinaryMove, MessageJoiner, randomNonce, sdpMatchesFingerprint, securityCode, splitMessage,
  type ChannelName, type ClipboardDirection, type ControllerMessage, type DenyReason, type DisplayInfo, type HostMessage, type InputMessage, type Permissions, type PointerShape, type Policy,
  type RpcMethod, type RpcParams, type RpcResults, type ServerToClient, type SessionDevice, type Signal, type TerminalMessage, type TerminalOutput,
} from "@remotemorrow/protocol";
import type { Socket } from "../socket";
import { FileTransfers } from "./transfers";

export type Phase = "requesting" | "connecting" | "ready" | "waiting" | "active" | "ended";
export interface LinkStats {
  rttMs: number | null; lossPct: number; mbps: number; fps: number; width: number; height: number;
  /** What the browsers actually negotiated, not what we hope for. */
  route: "Direct P2P" | "Relayed" | null; cipher: string | null; tls: string | null;
}
/** Lets a session be picked up again without asking. Kept in this page's memory only, never stored. */
export interface Credentials { permissions: Permissions; pin: string }
export interface ChatLine { id: number; from: string; text: string; mine: boolean }
export interface LogLine { at: number; text: string }
export interface SessionState {
  phase: Phase;
  code: string | null;
  device: SessionDevice | null;
  allowed: Permissions | null;
  policy: Policy | null;
  me: string;
  waitUntil: number | null;
  denied: { reason: DenyReason; message: string } | null;
  endReason: string | null;
  /** The computer should be back soon, so it's worth waiting for. */
  comingBack: boolean;
  signInScreen: boolean;
  /** The picture is one of Windows' protected screens right now. */
  secure: boolean;
  granted: Permissions | null;
  /** What the remote pointer looks like, when it's up to us to draw it. */
  pointer: PointerShape | null;
  displays: DisplayInfo[];
  displayId: string;
  clipboard: ClipboardDirection | "off";
  warnings: string[];
  chat: ChatLine[];
  log: LogLine[];
  stats: LinkStats;
  reconnecting: boolean;
}

const NO_STATS: LinkStats = { rttMs: null, lossPct: 0, mbps: 0, fps: 0, width: 0, height: 0, route: null, cipher: null, tls: null };
const START: SessionState = {
  phase: "requesting", code: null, device: null, allowed: null, policy: null, me: "", waitUntil: null, denied: null, endReason: null, comingBack: false, signInScreen: false, secure: false, granted: null, pointer: null, displays: [], displayId: "",
  clipboard: "off", warnings: [], chat: [], log: [], stats: NO_STATS, reconnecting: false,
};
const RPC_TIMEOUT = 200_000;
const CONNECT_TIMEOUT = 45_000;
const GIVE_UP_AFTER = 45_000;
const TRY_AGAIN_AFTER = 6_000;

/** Somebody else may be answering. The only trouble that must end a session at once. */
class IdentityError extends Error {}

/** One remote control session, from request to goodbye. React reads it through `subscribe` and `state`. */
export class RemoteSession {
  state: SessionState = START;
  readonly media = new MediaStream();
  readonly transfers: FileTransfers;
  onTerminal: (message: TerminalOutput) => void = () => {};
  onClipboard: (text: string) => void = () => {};
  onSmoothClickDone: (seq: number) => void = () => {};
  onCursorPos: (x: number, y: number) => void = () => {};

  #socket: Socket;
  #id: string | null = null;
  #pc: RTCPeerConnection | null = null;
  #channels = new Map<ChannelName, RTCDataChannel>();
  #joiner = new MessageJoiner();
  #identity: { fingerprint: string; nonce: string } | null = null;
  #commit: string | null = null;
  #hostFingerprint: string | null = null;
  #ice: (RTCIceCandidateInit | null)[] = [];
  #rpcId = 0;
  #calls = new Map<number, { resolve: (v: never) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  #listeners = new Set<() => void>();
  #cleanup: (() => void)[] = [];
  #turn: Promise<void> = Promise.resolve();
  #lastStats: { at: number; bytes: number; lost: number; got: number; frames: number } | null = null;
  #restart: ReturnType<typeof setTimeout> | undefined;
  #lostAt: number | null = null;
  #offers = 0;
  #lineId = 0;
  /** Set once a PIN has worked. */
  credentials: Credentials | null = null;
  #tried: Credentials | null = null;
  readonly automatic: boolean;

  constructor(socket: Socket, deviceId: string, resume: Credentials | null = null) {
    this.#socket = socket;
    this.#tried = resume;
    this.automatic = !!resume;
    this.transfers = new FileTransfers(this);
    this.#cleanup.push(
      socket.on((m) => this.#fromServer(m)),
      socket.onOpen(() => {
        // Before the server has answered there is nothing to resume, and the request itself may have been lost with the socket.
        if (this.#id) socket.send({ type: "session.resume", sessionId: this.#id });
        // The computer is probably on its way back too, so give it a moment.
        if (this.#lostAt) this.#tryAgain(1500);
      }),
    );
    socket.send({ type: "session.request", deviceId });
    const timer = setTimeout(() => {
      if (["requesting", "connecting"].includes(this.state.phase)) {
        this.#finish("The two computers couldn't reach each other. A firewall may be blocking the connection.", true, this.automatic);
      }
    }, CONNECT_TIMEOUT);
    const stats = setInterval(() => void this.#measure(), 1000);
    this.#cleanup.push(() => clearTimeout(timer), () => clearInterval(stats), () => clearTimeout(this.#restart));
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };
  #set(change: Partial<SessionState>): void {
    this.state = { ...this.state, ...change };
    this.#listeners.forEach((l) => l());
  }
  note(text: string): void {
    this.#set({ log: [...this.state.log.slice(-199), { at: Date.now(), text }] });
  }

  // ---- connecting --------------------------------------------------------------------------

  #fromServer(m: ServerToClient): void {
    if (m.type === "error" && this.state.phase === "requesting") return this.#finish(m.message, false, m.code === "offline");
    if (m.type === "session.created" && !this.#id) {
      this.#id = m.sessionId;
      this.#set({ phase: "connecting", device: m.device, allowed: m.allowed, policy: m.policy, me: m.requester.name });
      this.#turn = this.#turn.then(() => this.#prepare(m.iceServers));
    } else if (m.type === "signal" && m.sessionId === this.#id) {
      this.#turn = this.#turn.then(() => this.#signal(m.signal)).catch((err: Error) => {
        if (err instanceof IdentityError) return this.#finish(err.message, true);
        console.error(err);
        if (this.state.phase === "connecting") this.#finish("The connection couldn't be set up.", true, this.automatic);
        else this.note(`A reconnection step failed: ${err.message}`); // The next try may well work.
      });
    } else if (m.type === "session.ended" && m.sessionId === this.#id) this.#finish(m.reason, false, m.retry);
  }
  #send(signal: Signal): void {
    if (this.#id) this.#socket.send({ type: "signal", sessionId: this.#id, signal });
  }

  async #prepare(iceServers: RTCIceServer[]): Promise<void> {
    const certificate = await RTCPeerConnection.generateCertificate({ name: "ECDSA", namedCurve: "P-256" } as EcKeyGenParams);
    const pc = new RTCPeerConnection({ iceServers, certificates: [certificate], bundlePolicy: "max-bundle" });
    if (this.state.phase === "ended") return pc.close();
    this.#pc = pc;
    let fingerprint = certificate.getFingerprints?.().find((f) => f.algorithm === "sha-256")?.value?.toUpperCase();
    for (const [name, options] of Object.entries(CHANNELS)) this.#open(name as ChannelName, options);
    if (!fingerprint) {
      // Firefox can't read a certificate's fingerprint directly, but every offer contains it.
      fingerprint = /a=fingerprint:sha-256 (\S+)/i.exec((await pc.createOffer()).sdp ?? "")?.[1]?.toUpperCase();
      if (!fingerprint) throw new Error("This browser can't make a secure connection.");
    }
    this.#identity = { fingerprint, nonce: randomNonce() };
    pc.addTransceiver("video", { direction: "recvonly" });
    pc.addTransceiver("audio", { direction: "recvonly" });
    pc.ontrack = ({ track, receiver }) => {
      if ("jitterBufferTarget" in receiver) receiver.jitterBufferTarget = 0;
      if ("playoutDelayHint" in receiver) (receiver as unknown as { playoutDelayHint: number }).playoutDelayHint = 0;
      this.media.addTrack(track);
    };
    pc.onicecandidate = ({ candidate }) => this.#send({ kind: "ice", candidate: candidate ? (candidate.toJSON() as { candidate: string }) : null });
    pc.onconnectionstatechange = () => this.#connectionChanged();
  }

  async #signal(signal: Signal): Promise<void> {
    const pc = this.#pc, me = this.#identity;
    if (!pc || !me) return;
    switch (signal.kind) {
      case "commit":
        if (this.#commit) return;
        this.#commit = signal.commit;
        return this.#send({ kind: "key", ...me });
      case "reveal": {
        if (!this.#commit || this.#hostFingerprint) return;
        if ((await commitment(this.#id!, signal.fingerprint, signal.nonce)) !== this.#commit) throw new IdentityError("The remote computer's identity couldn't be verified, so the connection was stopped.");
        this.#hostFingerprint = signal.fingerprint;
        this.#set({
          code: await securityCode({ sessionId: this.#id!, hostFingerprint: signal.fingerprint, hostNonce: signal.nonce, controllerFingerprint: me.fingerprint, controllerNonce: me.nonce }),
        });
        return this.#offer(false);
      }
      case "answer":
        if (!this.#hostFingerprint || !sdpMatchesFingerprint(signal.sdp, this.#hostFingerprint)) throw new IdentityError("The remote computer's identity didn't match its security code, so the connection was stopped.");
        // Checked first, whichever offer it answers. Then, one that answers an earlier offer has nothing more to say.
        if (signal.number !== this.#offers || pc.signalingState !== "have-local-offer") return;
        await pc.setRemoteDescription({ type: "answer", sdp: signal.sdp });
        for (const c of this.#ice.splice(0)) await this.#addCandidate(c);
        return;
      case "ice":
        if (!pc.remoteDescription) return void this.#ice.push(signal.candidate as RTCIceCandidateInit | null);
        return this.#addCandidate(signal.candidate as RTCIceCandidateInit | null);
    }
  }

  /** One route that can't be used, for example because it belongs to an earlier attempt, says nothing about the others. */
  async #addCandidate(candidate: RTCIceCandidateInit | null): Promise<void> {
    await this.#pc!.addIceCandidate(candidate ?? undefined).catch((err) => console.debug("ignored a route:", err.message));
  }

  async #offer(iceRestart: boolean): Promise<void> {
    const pc = this.#pc!;
    const number = ++this.#offers;
    await pc.setLocalDescription(await pc.createOffer({ iceRestart }));
    this.#send({ kind: "offer", sdp: pc.localDescription!.sdp, number });
  }

  #connectionChanged(): void {
    const state = this.#pc?.connectionState;
    if (state === "connected") {
      clearTimeout(this.#restart);
      this.#restart = undefined;
      if (this.#lostAt) this.note("Connection restored");
      this.#lostAt = null;
      this.#set({ reconnecting: false });
    } else if ((state === "disconnected" || state === "failed") && this.state.phase !== "ended") {
      if (!this.#lostAt) this.note("Connection interrupted, reconnecting");
      this.#lostAt ??= Date.now();
      this.#set({ reconnecting: true });
      this.#restart ??= setTimeout(() => this.#reconnect(), state === "failed" ? 0 : 2500);
    }
  }
  /** Finds a new network path, for example after switching from Wi-Fi to a cable, without starting over. */
  #tryAgain(ms: number): void {
    clearTimeout(this.#restart);
    this.#restart = setTimeout(() => this.#reconnect(), ms);
  }
  #reconnect(): void {
    this.#restart = undefined;
    if (!this.#lostAt || this.state.phase === "ended") return;
    if (Date.now() - this.#lostAt > GIVE_UP_AFTER) return this.#finish("The connection was lost.", true, true);
    // Without the server an offer goes nowhere. Its return starts the next try.
    if (this.#socket.connected) this.#turn = this.#turn.then(() => this.#offer(true)).catch(() => {});
    this.#tryAgain(TRY_AGAIN_AFTER);
  }

  #open(name: ChannelName, options: RTCDataChannelInit): void {
    const channel = this.#pc!.createDataChannel(name, { ...options, negotiated: true });
    channel.binaryType = "arraybuffer";
    this.#channels.set(name, channel);
    if (name === "control") {
      channel.onopen = () => {
        if (this.state.phase === "connecting") {
          this.#set({ phase: "ready" });
          if (this.#tried) this.authorize(this.#tried.permissions, this.#tried.pin);
        }
        this.#cleanup.push(clearInterval.bind(null, setInterval(() => this.#control({ t: "ping", at: performance.now() }), 5000)));
      };
      channel.onmessage = ({ data }) => {
        const json = this.#joiner.push(data);
        if (json !== null) this.#fromHost(JSON.parse(json));
      };
    } else if (name === "terminal") channel.onmessage = ({ data }) => this.onTerminal(JSON.parse(data));
    else if (name === "files") channel.onmessage = ({ data }) => this.transfers.receive(data);
  }

  // ---- messages ----------------------------------------------------------------------------

  #control(message: ControllerMessage): void {
    const channel = this.#channels.get("control");
    if (channel?.readyState === "open") for (const part of splitMessage(JSON.stringify(message))) channel.send(part);
  }
  sendFileMessage = (m: Extract<ControllerMessage, { t: `file.${string}` }>) => this.#control(m);
  get fileChannel(): RTCDataChannel | undefined {
    return this.#channels.get("files");
  }

  #fromHost(m: HostMessage): void {
    switch (m.t) {
      case "auth.pending": return this.#set({ phase: "waiting", waitUntil: Date.now() + m.timeoutSeconds * 1000 });
      case "auth.denied": return this.#set({ phase: "ready", waitUntil: null, denied: { reason: m.reason, message: m.message } });
      case "auth.granted":
        this.credentials = this.#tried;
        this.#set({ signInScreen: m.signInScreen ?? false, phase: "active", waitUntil: null, denied: null, granted: m.permissions, displays: m.displays, displayId: m.displayId, clipboard: m.clipboard, warnings: m.warnings });
        return this.note(`Connected to ${this.state.device?.name}`);
      case "rpc.result":
      case "rpc.error": {
        const call = this.#calls.get(m.id);
        this.#calls.delete(m.id);
        clearTimeout(call?.timer);
        return m.t === "rpc.result" ? call?.resolve(m.result as never) : call?.reject(new Error(m.error));
      }
      case "displays": return this.#set({ displays: m.displays, displayId: m.displayId });
      case "cursor": return this.#set({ pointer: m.shape });
      case "chat": return this.#set({ chat: [...this.state.chat, { id: ++this.#lineId, from: m.from, text: m.text, mine: false }] });
      case "clipboard": return this.onClipboard(m.text);
      case "smooth_click.done": return this.onSmoothClickDone(m.seq);
      case "cursor.pos": return this.onCursorPos(m.x, m.y);
      case "secure":
        this.note(m.on ? "Windows is showing a protected screen" : "Back on the normal desktop");
        return this.#set({ secure: m.on });
      case "warning":
        this.note(m.text);
        return this.#set({ warnings: [...new Set([...this.state.warnings, m.text])] });
      case "bye": return this.#finish(m.reason, false, m.retry);
      case "file.ack": case "file.done": case "file.saved": case "file.error": return this.transfers.control(m);
    }
  }

  authorize(permissions: Permissions, pin?: string): void {
    this.#tried = pin ? { permissions, pin } : null;
    this.#set({ denied: null, phase: "waiting", waitUntil: null });
    this.#control({ t: "auth", permissions, ...(pin ? { pin } : {}) });
  }
  call<M extends RpcMethod>(method: M, params?: RpcParams<M>): Promise<RpcResults[M]> {
    if (this.state.phase !== "active") return Promise.reject(new Error("The session has ended."));
    const id = ++this.#rpcId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#calls.delete(id);
        reject(new Error("The remote computer took too long to answer."));
      }, RPC_TIMEOUT);
      this.#calls.set(id, { resolve: resolve as (v: never) => void, reject, timer });
      this.#control({ t: "rpc", id, method, params });
    });
  }
  chat(text: string): void {
    this.#control({ t: "chat", text });
    this.#set({ chat: [...this.state.chat, { id: ++this.#lineId, from: this.state.me, text, mine: true }] });
  }
  sendClipboard = (text: string) => this.#control({ t: "clipboard", text });
  terminal(message: TerminalMessage): void {
    const channel = this.#channels.get("terminal");
    if (channel?.readyState === "open") channel.send(JSON.stringify(message));
  }
  input(message: InputMessage, channelName: "input" | "pointer" = "input"): void {
    const channel = this.#channels.get(channelName);
    if (channel?.readyState !== "open") return;
    // On a congested link, stale pointer positions are worth less than the next one.
    if (channelName === "pointer" && channel.bufferedAmount > 4096) return;
    if (message.t === "move" && channelName === "pointer") channel.send(encodeBinaryMove(message.x, message.y));
    else channel.send(JSON.stringify(message));
  }
  /** Asks the computer to leave its pointer out of the picture, as ours is there at once. */
  async drawPointer(enabled: boolean): Promise<void> {
    if (!enabled) this.#set({ pointer: null });
    await this.call("pointer.local", { enabled }).catch(() => {}); // An older host app keeps it in the picture, which works too.
  }
  selectDisplay = async (id: string) => {
    await this.call("display.select", { id });
    this.#set({ displayId: id });
  };

  // ---- measuring ---------------------------------------------------------------------------

  async #measure(): Promise<void> {
    const pc = this.#pc;
    if (!pc || pc.connectionState !== "connected") return;
    const report = await pc.getStats();
    const next = { ...this.state.stats };
    const now = { at: performance.now(), bytes: 0, lost: 0, got: 0, frames: 0 };
    let pairId: string | undefined;
    report.forEach((s) => {
      if (s.type === "transport") {
        now.bytes = (s.bytesReceived ?? 0) + (s.bytesSent ?? 0);
        pairId = s.selectedCandidatePairId;
        next.cipher = s.srtpCipher ?? s.dtlsCipher ?? null;
        next.tls = s.tlsVersion ? ({ FEFD: "DTLS 1.2", FEFC: "DTLS 1.3" }[String(s.tlsVersion).toUpperCase()] ?? "DTLS") : null;
      }
      if (s.type === "inbound-rtp" && s.kind === "video") {
        now.lost = s.packetsLost ?? 0;
        now.got = s.packetsReceived ?? 0;
        now.frames = s.framesDecoded ?? 0;
        next.width = s.frameWidth ?? 0;
        next.height = s.frameHeight ?? 0;
      }
    });
    report.forEach((s) => {
      if (s.type !== "candidate-pair" || (pairId ? s.id !== pairId : !(s.nominated && s.state === "succeeded"))) return;
      next.rttMs = s.currentRoundTripTime === undefined ? null : Math.round(s.currentRoundTripTime * 1000);
      const kinds = [report.get(s.localCandidateId)?.candidateType, report.get(s.remoteCandidateId)?.candidateType];
      next.route = kinds.includes("relay") ? "Relayed" : "Direct P2P";
    });
    const last = this.#lastStats;
    if (last) {
      const seconds = (now.at - last.at) / 1000;
      next.mbps = Math.max(0, ((now.bytes - last.bytes) * 8) / seconds / 1e6);
      next.fps = Math.max(0, Math.round((now.frames - last.frames) / seconds));
      const lost = Math.max(0, now.lost - last.lost), got = now.got - last.got;
      next.lossPct = lost + got > 0 ? (100 * lost) / (lost + got) : 0;
    }
    this.#lastStats = now;
    if (this.state.phase !== "ended") this.#set({ stats: next });
  }

  // ---- ending ------------------------------------------------------------------------------

  end(reason = "You disconnected."): void {
    if (this.state.phase === "ended") return;
    this.#control({ t: "bye" });
    this.#finish(reason, true);
  }
  #finish(reason: string, tellServer: boolean, comingBack = false): void {
    if (this.state.phase === "ended") return;
    this.#set({ phase: "ended", endReason: reason, comingBack, reconnecting: false });
    if (tellServer && this.#id) this.#socket.send({ type: "session.end", sessionId: this.#id, reason: reason.slice(0, 200) });
    this.transfers.stop();
    for (const { reject, timer } of this.#calls.values()) {
      clearTimeout(timer);
      reject(new Error("The session has ended."));
    }
    this.#calls.clear();
    this.#cleanup.splice(0).forEach((f) => f());
    const pc = this.#pc;
    setTimeout(() => pc?.close(), 100);
  }
}
