import type { ChannelName, IceServer, Signal } from "@remotemorrow/protocol";
import type { Pixels } from "../native/direct-screen.ts";

/** `pushed`: the picture arrives as "pixels" messages, instead of the engine capturing the screen itself. */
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
  | { type: "bytes"; sessionId: string; bytes: number }
  | { type: "rtt"; sessionId: string; rttMs: number }
  | { type: "error"; sessionId: string; message: string };
