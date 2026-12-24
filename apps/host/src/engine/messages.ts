import type { ChannelName, IceServer, Signal } from "@remotemorrow/protocol";
import type { Pixels } from "../native/direct-screen.ts";

/** `pushed`: the picture arrives as "pixels" messages, as the system won't let the engine capture this screen. */
export interface MediaSource { id: string; width: number; height: number; pushed: boolean }

/** Between the host's main process and the hidden window that runs WebRTC. */
export type ToEngine =
  | { type: "start"; sessionId: string; iceServers: IceServer[] }
  | { type: "signal"; sessionId: string; signal: Signal }
  | { type: "send"; sessionId: string; channel: ChannelName; data: string | ArrayBuffer }
  | { type: "media"; sessionId: string; source: MediaSource | null; audio: boolean; quality: "auto" | "sharp" | "smooth" }
  | { type: "pixels"; sessionId: string; pixels: Pixels }
  | { type: "close"; sessionId: string };

export type FromEngine =
  | { type: "ready" }
  | { type: "signal"; sessionId: string; signal: Signal }
  | { type: "code"; sessionId: string; code: string }
  | { type: "message"; sessionId: string; channel: ChannelName; data: string | ArrayBuffer }
  | { type: "state"; sessionId: string; state: "connected" | "interrupted" | "failed" }
  | { type: "media-ended"; sessionId: string }
  /** The system hands over almost no pictures. Either nothing moves, or capturing doesn't work properly. */
  | { type: "media-slow"; sessionId: string }
  | { type: "bytes"; sessionId: string; bytes: number }
  | { type: "error"; sessionId: string; message: string };
