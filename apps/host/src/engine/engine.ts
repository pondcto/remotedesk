import {
  CHANNELS, commitment, randomNonce, sdpMatchesFingerprint, securityCode, type ChannelName, type IceServer, type Signal,
} from "@remotemorrow/protocol";
import type { Pixels } from "../native/direct-screen.ts";
import type { FromEngine, MediaSource, ToEngine } from "./messages.ts";

declare const bridge: { send(message: FromEngine): void; onMessage(handler: (message: ToEngine) => void): void; testPattern: boolean };

const FILE_BUFFER_HIGH = 4 * 1024 * 1024;
const FILE_BUFFER_LOW = 1024 * 1024;
const QUALITY = {
  auto: { fps: 60, bitrate: 15_000_000, hint: "detail", degrade: "balanced" },
  sharp: { fps: 30, bitrate: 25_000_000, hint: "text", degrade: "maintain-resolution" },
  smooth: { fps: 60, bitrate: 12_000_000, hint: "motion", degrade: "maintain-framerate" },
} as const;

/** One viewer's connection. It carries messages but never judges them; the main process does that. */
class Peer {
  #id: string;
  #pc: RTCPeerConnection;
  #fingerprint: string;
  #nonce = randomNonce();
  #peerFingerprint: string | null = null;
  #channels = new Map<ChannelName, RTCDataChannel>();
  #video: MediaStream | null = null;
  #audio: MediaStream | null = null;
  #pushed = new PushedScreen();
  #files: ArrayBuffer[] = [];
  #ice: (RTCIceCandidateInit | null)[] = [];
  #timer: number;
  #watch: number;
  #pictures = { pushed: false, frames: -1, slow: 0 };
  #mediaTurn: Promise<void> = Promise.resolve();
  #closed = false;
  #silent = false;

  static async create(id: string, iceServers: IceServer[]): Promise<Peer> {
    const certificate = await RTCPeerConnection.generateCertificate({ name: "ECDSA", namedCurve: "P-256" } as EcKeyGenParams);
    const print = certificate.getFingerprints().find((f) => f.algorithm === "sha-256")!.value!.toUpperCase();
    return new Peer(id, new RTCPeerConnection({ iceServers, certificates: [certificate], bundlePolicy: "max-bundle" }), print);
  }

  private constructor(id: string, pc: RTCPeerConnection, fingerprint: string) {
    this.#id = id;
    this.#pc = pc;
    this.#fingerprint = fingerprint;
    for (const [name, options] of Object.entries(CHANNELS)) this.#open(name as ChannelName, options);
    pc.onicecandidate = ({ candidate }) => this.#signal({ kind: "ice", candidate: candidate ? (candidate.toJSON() as { candidate: string }) : null });
    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      if (state === "connected") bridge.send({ type: "state", sessionId: id, state: "connected" });
      if (state === "disconnected") bridge.send({ type: "state", sessionId: id, state: "interrupted" });
      if (state === "failed") bridge.send({ type: "state", sessionId: id, state: "failed" });
    };
    this.#timer = window.setInterval(() => void this.#reportBytes(), 5000);
    this.#watch = window.setInterval(() => void this.#watchPictures(), 1500);
    void commitment(id, fingerprint, this.#nonce).then((commit) => this.#signal({ kind: "commit", commit }));
  }

  #signal(signal: Signal): void {
    if (!this.#closed) bridge.send({ type: "signal", sessionId: this.#id, signal });
  }

  #open(name: ChannelName, options: RTCDataChannelInit): void {
    const channel = this.#pc.createDataChannel(name, { ...options, negotiated: true });
    channel.binaryType = "arraybuffer";
    channel.onmessage = ({ data }) => bridge.send({ type: "message", sessionId: this.#id, channel: name, data });
    if (name === "files") {
      channel.bufferedAmountLowThreshold = FILE_BUFFER_LOW;
      channel.onbufferedamountlow = () => this.#flushFiles();
    }
    this.#channels.set(name, channel);
  }

  async signal(signal: Signal): Promise<void> {
    const pc = this.#pc;
    switch (signal.kind) {
      case "key": {
        if (this.#peerFingerprint) return; // The identity is fixed for the life of the session.
        this.#peerFingerprint = signal.fingerprint;
        this.#signal({ kind: "reveal", fingerprint: this.#fingerprint, nonce: this.#nonce });
        const code = await securityCode({
          sessionId: this.#id, hostFingerprint: this.#fingerprint, hostNonce: this.#nonce, controllerFingerprint: signal.fingerprint, controllerNonce: signal.nonce,
        });
        return bridge.send({ type: "code", sessionId: this.#id, code });
      }
      case "offer": {
        // An offer from any certificate but the one behind the security code is somebody else.
        if (!this.#peerFingerprint || !sdpMatchesFingerprint(signal.sdp, this.#peerFingerprint)) throw new Error("The viewer's identity didn't match its security code");
        await pc.setRemoteDescription({ type: "offer", sdp: signal.sdp });
        // Send directions are agreed now, with no tracks attached. Media starts only once access is granted.
        for (const t of pc.getTransceivers()) t.direction = "sendonly";
        await pc.setLocalDescription();
        this.#signal({ kind: "answer", sdp: pc.localDescription!.sdp, number: signal.number });
        for (const candidate of this.#ice.splice(0)) await this.#addCandidate(candidate);
        return;
      }
      case "ice":
        if (!pc.remoteDescription) return void this.#ice.push(signal.candidate as RTCIceCandidateInit | null);
        return this.#addCandidate(signal.candidate as RTCIceCandidateInit | null);
    }
  }

  /** One route that can't be used, for example because it belongs to an earlier attempt, says nothing about the others. */
  async #addCandidate(candidate: RTCIceCandidateInit | null): Promise<void> {
    await this.#pc.addIceCandidate(candidate ?? undefined).catch((err) => console.debug("ignored a route:", err.message));
  }

  send(name: ChannelName, data: string | ArrayBuffer): void {
    const channel = this.#channels.get(name);
    if (channel?.readyState !== "open") return;
    if (typeof data === "string") return channel.send(data);
    this.#files.push(data);
    this.#flushFiles();
  }
  #flushFiles(): void {
    const channel = this.#channels.get("files")!;
    while (this.#files.length && channel.readyState === "open" && channel.bufferedAmount < FILE_BUFFER_HIGH) channel.send(this.#files.shift()!);
  }

  /** Runs changes one after another, so quick monitor switches can't finish out of order. */
  media(m: Extract<ToEngine, { type: "media" }>): Promise<void> {
    return (this.#mediaTurn = this.#mediaTurn.catch(() => {}).then(() => this.#applyMedia(m)));
  }

  async #applyMedia({ source, audio, quality }: Extract<ToEngine, { type: "media" }>): Promise<void> {
    const q = QUALITY[quality];
    const sender = (kind: "video" | "audio") => this.#pc.getTransceivers().find((t) => t.receiver.track.kind === kind)?.sender;
    const old = this.#video;
    this.#pictures = { pushed: !!source?.pushed, frames: -1, slow: 0 };
    this.#video = source && !this.#closed ? (source.pushed ? this.#pushed.stream(source) : await capture(source, q.fps)) : null;
    const track = this.#video?.getVideoTracks()[0] ?? null;
    if (track) {
      track.contentHint = q.hint;
      // Fires only when the system stops the capture, not when we do.
      track.onended = () => {
        if (!this.#closed && this.#video?.getVideoTracks()[0] === track) bridge.send({ type: "media-ended", sessionId: this.#id });
      };
    }
    const video = sender("video");
    await video?.replaceTrack(track);
    old?.getTracks().forEach((t) => t.stop());
    if (video && track) {
      const params = video.getParameters();
      params.degradationPreference = q.degrade;
      for (const e of params.encodings) Object.assign(e, { maxBitrate: q.bitrate, maxFramerate: q.fps, priority: "high", networkPriority: "high" });
      await video.setParameters(params);
    }
    if (audio !== !!this.#audio) {
      this.#audio?.getTracks().forEach((t) => t.stop());
      this.#audio = null;
      // Sound that doesn't work must not take the picture down with it, nor be tried again on every screen change.
      if (audio && source && !this.#closed && !this.#silent) {
        this.#audio = await captureAudio(source.id).catch((err: Error) => {
          this.#silent = true;
          bridge.send({ type: "error", sessionId: this.#id, message: `Sound isn't available (${err.message})` });
          return null;
        });
      }
      await sender("audio")?.replaceTrack(this.#audio?.getAudioTracks()[0] ?? null);
    }
    if (this.#closed) this.#stopMedia();
  }
  pixels(pixels: Pixels): void {
    this.#pushed.draw(pixels);
  }
  #stopMedia(): void {
    for (const stream of [this.#video, this.#audio]) stream?.getTracks().forEach((t) => t.stop());
  }

  /** Says so when hardly anything comes in, after 3 seconds and then every 15. */
  async #watchPictures(): Promise<void> {
    const p = this.#pictures;
    if (this.#closed || p.pushed || !this.#video) return;
    for (const s of (await this.#pc.getStats()).values()) {
      if (s.type !== "media-source" || s.kind !== "video" || typeof s.frames !== "number") continue;
      const few = p.frames >= 0 && s.frames - p.frames <= 4;
      p.frames = s.frames;
      p.slow = few ? p.slow + 1 : 0;
      if (p.slow % 10 === 2) bridge.send({ type: "media-slow", sessionId: this.#id });
    }
  }
  async #reportBytes(): Promise<void> {
    if (this.#closed) return;
    for (const s of (await this.#pc.getStats()).values()) {
      if (s.type === "transport") bridge.send({ type: "bytes", sessionId: this.#id, bytes: (s.bytesSent ?? 0) + (s.bytesReceived ?? 0) });
    }
  }

  close(): void {
    this.#closed = true;
    clearInterval(this.#timer);
    clearInterval(this.#watch);
    this.#pushed.stop();
    this.#stopMedia();
    // Give a final message, such as the reason for ending, time to leave.
    setTimeout(() => this.#pc.close(), 300);
  }
}

/** A video track painted from pixels sent by the main process. */
class PushedScreen {
  #canvas = document.createElement("canvas");
  #context = this.#canvas.getContext("2d", { alpha: false, desynchronized: true })!;
  #track: CanvasCaptureMediaStreamTrack | null = null;
  #timer = 0;

  #resize(width: number, height: number): void {
    if (this.#canvas.width === width && this.#canvas.height === height) return;
    this.#canvas.width = width;
    this.#canvas.height = height;
  }
  stream({ width, height }: MediaSource): MediaStream {
    this.#resize(width, height);
    const stream = this.#canvas.captureStream(0);
    this.#track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
    // These screens can stand still for minutes. Repeating the picture lets a viewer who lost a packet catch up.
    clearInterval(this.#timer);
    this.#timer = window.setInterval(() => {
      if (this.#track?.readyState === "live") this.#track.requestFrame();
      else this.stop();
    }, 500);
    return stream;
  }
  /** May run before `stream`: what's painted then is already there when the track starts. */
  draw({ width, height, y, data }: Pixels): void {
    this.#resize(width, height);
    this.#context.putImageData(new ImageData(new Uint8ClampedArray(data), width), 0, y);
    this.#track?.requestFrame();
  }
  stop(): void {
    clearInterval(this.#timer);
    this.#track = null;
  }
}

async function capture(source: MediaSource, fps: number): Promise<MediaStream> {
  if (bridge.testPattern) return testPattern();
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: { chromeMediaSource: "desktop", chromeMediaSourceId: source.id, maxWidth: source.width, maxHeight: source.height, maxFrameRate: fps } } as unknown as MediaTrackConstraints,
  });
}

/** Chromium only hands out system sound together with a picture, so a tiny one is requested and dropped. */
async function captureAudio(sourceId: string): Promise<MediaStream> {
  if (bridge.testPattern) return new MediaStream();
  // The second way takes another route through Chromium, which can work where the first doesn't.
  const stream = await legacyAudio(sourceId).catch(() => navigator.mediaDevices.getDisplayMedia({ audio: true, video: { width: 16, height: 16, frameRate: 1 } }));
  if (!stream.getAudioTracks().length) throw new Error("no sound device");
  stream.getVideoTracks().forEach((t) => {
    t.stop();
    stream.removeTrack(t);
  });
  return stream;
}
function legacyAudio(sourceId: string): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: "desktop" } } as unknown as MediaTrackConstraints,
    video: { mandatory: { chromeMediaSource: "desktop", chromeMediaSourceId: sourceId, maxWidth: 16, maxHeight: 16, maxFrameRate: 1 } } as unknown as MediaTrackConstraints,
  });
}

/** Stands in for the real screen in automated tests, which must not record whatever is on the desktop. */
function testPattern(): MediaStream {
  const canvas = document.createElement("canvas");
  canvas.width = 1920;
  canvas.height = 1080;
  const c = canvas.getContext("2d")!;
  let frame = 0;
  const timer = setInterval(() => {
    const g = c.createLinearGradient(0, 0, 1920, 1080);
    g.addColorStop(0, "#1e3a8a");
    g.addColorStop(1, "#6d28d9");
    c.fillStyle = g;
    c.fillRect(0, 0, 1920, 1080);
    c.fillStyle = "#fff";
    c.font = "64px sans-serif";
    c.fillText(`Test pattern ${++frame}`, 120, 200);
    c.fillRect((frame * 12) % 1920, 900, 80, 80);
  }, 33);
  const stream = canvas.captureStream(30);
  stream.getVideoTracks()[0]!.addEventListener("ended", () => clearInterval(timer));
  return stream;
}

const peers = new Map<string, Peer>();
const queues = new Map<string, Promise<void>>();

async function handle(m: ToEngine): Promise<void> {
  if (m.type === "start") return void peers.set(m.sessionId, await Peer.create(m.sessionId, m.iceServers));
  const peer = peers.get(m.sessionId);
  if (!peer) return;
  if (m.type === "signal") return peer.signal(m.signal);
  if (m.type === "media") return peer.media(m);
  if (m.type === "close") {
    peers.delete(m.sessionId);
    queues.delete(m.sessionId);
    peer.close();
  }
}

bridge.onMessage((m) => {
  if (m.type === "send") return peers.get(m.sessionId)?.send(m.channel, m.data);
  if (m.type === "pixels") return peers.get(m.sessionId)?.pixels(m.pixels);
  // Signals depend on their order, and some steps are asynchronous.
  const done = (queues.get(m.sessionId) ?? Promise.resolve()).then(() => handle(m)).catch((err) => bridge.send({ type: "error", sessionId: m.sessionId, message: String(err?.message ?? err) }));
  if (m.type !== "close") queues.set(m.sessionId, done);
});
bridge.send({ type: "ready" });
