import {
  CHANNELS, commitment, randomNonce, sdpMatchesFingerprint, securityCode, type ChannelName, type IceServer, type Signal,
} from "@remotemorrow/protocol";
import type { Pixels } from "../native/direct-screen.ts";
import type { FromEngine, MediaSource, ToEngine } from "./messages.ts";
import { tuneOffer } from "./offer.ts";

declare const bridge: { send(message: FromEngine): void; onMessage(handler: (message: ToEngine) => void): void; testPattern: boolean };

const FILE_BUFFER_HIGH = 4 * 1024 * 1024;
const FILE_BUFFER_LOW = 1024 * 1024;
/** With the hint "motion" the picture may get a little softer while a lot changes. With "text" it stays sharp and comes less often. */
const QUALITY = {
  auto: { fps: 60, bitrate: 40_000_000, hint: "text", degrade: "maintain-resolution" },
  sharp: { fps: 30, bitrate: 40_000_000, hint: "text", degrade: "maintain-resolution" },
  smooth: { fps: 60, bitrate: 20_000_000, hint: "motion", degrade: "maintain-framerate" },
} as const;
/** What passes through the relay is paid for by whoever runs it. */
const RELAY_BITRATE = 15_000_000;

/** Whether this computer has a chip that encodes H.264. That is quicker than any program, and leaves the processor alone. */
const chip: Promise<boolean> = navigator.mediaCapabilities.encodingInfo({
  type: "webrtc", video: { contentType: "video/H264;level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f", width: 1920, height: 1080, bitrate: 15_000_000, framerate: 60 },
}).then((i) => i.supported && i.powerEfficient, () => false);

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
  #bitrate = 0;
  #relayed = false;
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
      if (state === "connected") {
        bridge.send({ type: "state", sessionId: id, state: "connected" });
        void this.#checkTransport();
      }
      if (state === "disconnected") bridge.send({ type: "state", sessionId: id, state: "interrupted" });
      if (state === "failed") bridge.send({ type: "state", sessionId: id, state: "failed" });
    };
    this.#timer = window.setInterval(() => void this.#checkTransport(), 2000);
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
        await pc.setRemoteDescription({ type: "offer", sdp: tuneOffer(signal.sdp, await chip) });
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
    this.#video = source && !this.#closed ? (source.pushed ? this.#pushed.stream() : await capture(source, q.fps)) : null;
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
      for (const e of params.encodings) {
        Object.assign(e, { maxBitrate: this.#limit(q.bitrate), maxFramerate: q.fps, priority: "high", networkPriority: "high" });
        // Pushed pictures come at the right pace already. A limit here would drop a change that follows a repeated picture closely.
        if (source?.pushed) delete e.maxFramerate;
      }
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

  #limit(bitrate: number): number {
    this.#bitrate = bitrate;
    return this.#relayed ? Math.min(bitrate, RELAY_BITRATE) : bitrate;
  }
  async #checkTransport(): Promise<void> {
    if (this.#closed) return;
    const stats = await this.#pc.getStats();
    let rttMs: number | null = null;
    for (const s of stats.values()) {
      if (s.type === "candidate-pair" && s.nominated && s.state === "succeeded" && s.currentRoundTripTime !== undefined) {
        rttMs = Math.round(s.currentRoundTripTime * 1000);
      }
      if (s.type !== "transport") continue;
      bridge.send({ type: "bytes", sessionId: this.#id, bytes: (s.bytesSent ?? 0) + (s.bytesReceived ?? 0) });
      const pair = stats.get(s.selectedCandidatePairId);
      const relayed = [pair?.localCandidateId, pair?.remoteCandidateId].some((id) => stats.get(id)?.candidateType === "relay");
      if (!pair || relayed === this.#relayed) continue;
      this.#relayed = relayed;
      const track = this.#video?.getVideoTracks()[0];
      if (relayed && track) track.contentHint = "motion";
      const video = this.#pc.getTransceivers().find((t) => t.receiver.track.kind === "video")?.sender, params = video?.getParameters();
      if (!params?.encodings.length || !this.#bitrate) continue;
      // Relayed connections have tight bandwidth: prefer framerate over sharpness so the session feels responsive.
      if (relayed) params.degradationPreference = "maintain-framerate";
      for (const e of params.encodings) {
        e.maxBitrate = this.#limit(this.#bitrate);
        if (relayed) e.scaleResolutionDownBy = Math.max(e.scaleResolutionDownBy ?? 1, 1.5);
      }
      await video!.setParameters(params);
    }
    if (rttMs !== null) bridge.send({ type: "rtt", sessionId: this.#id, rttMs });
  }

  close(): void {
    this.#closed = true;
    clearInterval(this.#timer);
    this.#pushed.stop();
    this.#stopMedia();
    setTimeout(() => this.#pc.close(), 100);
  }
}

/** Chromium's way to make a video track out of single pictures. TypeScript doesn't know it. */
declare class MediaStreamTrackGenerator extends MediaStreamTrack {
  constructor(options: { kind: "video" });
  readonly writable: WritableStream<VideoFrame>;
}

/** A video track made of pixels sent by the main process, handed to the encoder without a detour through a canvas. */
class PushedScreen {
  #picture = new Uint8Array(0);
  #width = 0;
  #height = 0;
  #track: MediaStreamTrackGenerator | null = null;
  #writer: WritableStreamDefaultWriter<VideoFrame> | null = null;
  #busy = false;
  #waiting = false;
  #timer = 0;
  #repeats = 0;

  stream(): MediaStream {
    this.#track = new MediaStreamTrackGenerator({ kind: "video" });
    this.#writer = this.#track.writable.getWriter();
    this.#busy = this.#waiting = false;
    this.#changed();
    return new MediaStream([this.#track]);
  }
  /** May run before `stream`: what arrived until then is shown when the track starts. */
  draw({ width, height, y, rows, last, data }: Pixels): void {
    if (this.#width !== width || this.#height !== height) {
      this.#picture = new Uint8Array((width * height * 3) / 2);
      [this.#width, this.#height] = [width, height];
    }
    const size = width * height, part = width * rows;
    this.#picture.set(new Uint8Array(data, 0, part), width * y);
    this.#picture.set(new Uint8Array(data, part, part / 4), size + (width * y) / 4);
    this.#picture.set(new Uint8Array(data, (part * 5) / 4, part / 4), (size * 5) / 4 + (width * y) / 4);
    if (last) this.#changed();
  }
  #changed(): void {
    this.#repeats = 0;
    this.#show();
    this.#repeat();
  }
  /** A still picture is sent again, quickly at first: that sharpens what had to be sent in a hurry, and lets a viewer who lost a packet catch up. */
  #repeat(): void {
    clearTimeout(this.#timer);
    this.#timer = window.setTimeout(() => {
      this.#show();
      this.#repeat();
    }, Math.min(500, 16 * 2 ** this.#repeats++));
  }
  /** While the last picture is still being taken in, only the newest one after it matters. */
  #show(): void {
    const writer = this.#writer;
    if (!writer || !this.#width) return;
    if (this.#track!.readyState !== "live") return this.stop();
    if (this.#busy) return void (this.#waiting = true);
    this.#busy = true;
    const frame = new VideoFrame(this.#picture, { format: "I420", codedWidth: this.#width, codedHeight: this.#height, timestamp: performance.now() * 1000 });
    writer.write(frame).catch(() => frame.close()).finally(() => {
      if (this.#writer !== writer) return;
      this.#busy = false;
      if (this.#waiting) {
        this.#waiting = false;
        this.#show();
      }
    });
  }
  stop(): void {
    clearTimeout(this.#timer);
    this.#track = this.#writer = null;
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
