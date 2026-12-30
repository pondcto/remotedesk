import { z } from "zod";
import { Permissions, type ClipboardDirection } from "./common.ts";

/** Messages exchanged directly between controller and host over encrypted WebRTC data channels. */

export const CHANNELS = {
  control: { id: 0, ordered: true },
  input: { id: 1, ordered: true },
  /** Mouse movement only: a lost position is superseded by the next one. */
  pointer: { id: 2, ordered: true, maxRetransmits: 0 },
  files: { id: 3, ordered: true },
  terminal: { id: 4, ordered: true },
} as const;
export type ChannelName = keyof typeof CHANNELS;

export interface DisplayInfo { id: string; label: string; width: number; height: number; primary: boolean }

export interface SystemStats {
  at: number;
  cpu: number;
  cpuModel: string;
  cpuCores: number;
  memUsed: number;
  memTotal: number;
  /** Bytes per second; null when the platform can't report it. */
  diskRead: number | null;
  diskWrite: number | null;
  netDown: number;
  netUp: number;
}

export interface ProcessInfo { pid: number; name: string; cpu: number; mem: number; user: string; restartable: boolean }
export interface FileEntry { name: string; dir: boolean; size: number; modified: number }
export interface DirListing { path: string; parent: string | null; entries: FileEntry[]; truncated: boolean }
export interface Place { name: string; path: string }
export interface EventLogEntry { time: string; level: "critical" | "error" | "warning" | "info"; source: string; id: string; message: string }
export interface SpecSection { title: string; rows: [string, string][] }

export const SystemAction = z.enum([
  "restart", "safe_mode", "flush_dns", "check_updates", "report", "lock", "task_manager", "sign_out", "secure_attention",
]);
export type SystemAction = z.infer<typeof SystemAction>;

const id = z.number().int().nonnegative();
const path = z.string().max(4096);
const none = z.object({}).optional();

/** Request/response calls the controller can make. Parsed and permission-checked in the host's main process. */
export const Rpc = {
  "display.select": { params: z.object({ id: z.string().max(200) }), permission: null },
  "quality.set": { params: z.object({ mode: z.enum(["auto", "sharp", "smooth"]) }), permission: null },
  "audio.set": { params: z.object({ enabled: z.boolean() }), permission: "audio" },
  /** The viewer draws the mouse pointer itself, so that it never lags behind the hand. */
  "pointer.local": { params: z.object({ enabled: z.boolean() }), permission: "control" },
  "input.block": { params: z.object({ enabled: z.boolean() }), permission: "blockInput" },
  "recording.notify": { params: z.object({ active: z.boolean() }), permission: null },
  "stats.get": { params: none, permission: "system" },
  "process.list": { params: none, permission: "system" },
  "process.end": { params: z.object({ pid: id }), permission: "system" },
  "process.restart": { params: z.object({ pid: id }), permission: "system" },
  "specs.get": { params: none, permission: "system" },
  "events.list": { params: z.object({ log: z.enum(["system", "application"]) }), permission: "system" },
  "system.action": { params: z.object({ action: SystemAction }), permission: "system" },
  "terminal.open": { params: z.object({ cols: z.number().int().min(20).max(500), rows: z.number().int().min(5).max(300) }), permission: "system" },
  "terminal.elevated": { params: z.object({ command: z.string().min(1).max(4000) }), permission: "system" },
  "fs.places": { params: none, permission: "files" },
  "fs.list": { params: z.object({ path }), permission: "files" },
  "fs.mkdir": { params: z.object({ path }), permission: "files" },
  "fs.rename": { params: z.object({ path, name: z.string().min(1).max(255) }), permission: "files" },
  "fs.delete": { params: z.object({ path }), permission: "files" },
  "file.download": { params: z.object({ id, path }), permission: "files" },
  "file.upload": { params: z.object({ id, dir: path, name: z.string().min(1).max(255), size: z.number().int().nonnegative(), overwrite: z.boolean() }), permission: "files" },
} as const satisfies Record<string, { params: z.ZodType; permission: keyof Permissions | null }>;

export type RpcMethod = keyof typeof Rpc;
export type RpcParams<M extends RpcMethod> = z.input<(typeof Rpc)[M]["params"]>;
export interface RpcResults {
  "display.select": null;
  "quality.set": null;
  "audio.set": null;
  "pointer.local": null;
  "input.block": null;
  "recording.notify": null;
  "stats.get": SystemStats;
  "process.list": ProcessInfo[];
  "process.end": null;
  "process.restart": null;
  "specs.get": SpecSection[];
  "events.list": EventLogEntry[];
  "system.action": { message: string; report?: string };
  "terminal.open": { shell: string };
  "terminal.elevated": { output: string };
  "fs.places": { home: string; places: Place[] };
  "fs.list": DirListing;
  "fs.mkdir": null;
  "fs.rename": null;
  "fs.delete": null;
  "file.download": { size: number; name: string };
  "file.upload": { path: string };
}

export const ControllerMessage = z.discriminatedUnion("t", [
  z.object({ t: z.literal("auth"), permissions: Permissions, pin: z.string().regex(/^\d{6,12}$/).optional() }),
  z.object({ t: z.literal("rpc"), id, method: z.string().max(40), params: z.unknown().optional() }),
  z.object({ t: z.literal("chat"), text: z.string().trim().min(1).max(2000) }),
  z.object({ t: z.literal("clipboard"), text: z.string().max(1_000_000) }),
  z.object({ t: z.literal("file.ack"), id, offset: z.number().nonnegative() }),
  z.object({ t: z.literal("file.pause"), id }),
  z.object({ t: z.literal("file.resume"), id }),
  z.object({ t: z.literal("file.cancel"), id }),
  z.object({ t: z.literal("ping"), at: z.number() }),
  z.object({ t: z.literal("bye") }),
]);
export type ControllerMessage = z.infer<typeof ControllerMessage>;

export type PointerShape = { css: string } | { image: string; width: number; height: number; hotX: number; hotY: number };

export type DenyReason = "declined" | "timeout" | "bad_pin" | "locked_out" | "pin_required" | "paused" | "error";

export type HostMessage =
  | { t: "auth.pending"; timeoutSeconds: number }
  | {
      t: "auth.granted"; permissions: Permissions; displays: DisplayInfo[]; displayId: string;
      clipboard: ClipboardDirection | "off"; warnings: string[];
      /** The lock screen, sign-in screen and administrator prompts can be seen and used. */
      signInScreen: boolean;
    }
  | { t: "auth.denied"; reason: DenyReason; message: string; retry: boolean }
  | { t: "rpc.result"; id: number; result: unknown }
  | { t: "rpc.error"; id: number; error: string }
  | { t: "displays"; displays: DisplayInfo[]; displayId: string }
  | { t: "chat"; text: string; from: string }
  | { t: "clipboard"; text: string }
  | { t: "file.ack"; id: number; offset: number }
  | { t: "file.done"; id: number; size: number }
  | { t: "file.saved"; id: number }
  | { t: "file.error"; id: number; error: string }
  | { t: "pong"; at: number }
  /** Something isn't working, though the session goes on. */
  | { t: "warning"; text: string }
  /** What the pointer looks like now: a CSS name, or a picture as RGBA in base64. Null: it's in the picture. */
  | { t: "cursor"; shape: PointerShape | null }
  /** Current cursor position as display fractions, sent after a smooth_click completes or is cancelled. */
  | { t: "cursor.pos"; x: number; y: number }
  /** The smooth_click animation finished and the click was executed. */
  | { t: "smooth_click.done"; seq: number }
  /** Windows is showing an administrator prompt, or its lock or sign-in screen. */
  | { t: "secure"; on: boolean }
  /** `retry`: the computer expects to be back shortly, so waiting for it makes sense. */
  | { t: "bye"; reason: string; retry?: boolean };

/** Coordinates are fractions of the selected display, so the two resolutions never need to agree. */
const unit = z.number().min(0).max(1);
export const InputMessage = z.discriminatedUnion("t", [
  z.object({ t: z.literal("move"), x: unit, y: unit }),
  z.object({ t: z.literal("button"), x: unit, y: unit, button: z.enum(["left", "middle", "right", "back", "forward"]), down: z.boolean() }),
  z.object({ t: z.literal("wheel"), dx: z.number().min(-5000).max(5000), dy: z.number().min(-5000).max(5000) }),
  z.object({ t: z.literal("key"), code: z.string().max(32), down: z.boolean() }),
  z.object({ t: z.literal("text"), text: z.string().max(5000) }),
  z.object({ t: z.literal("release") }),
  /** Smoothly move the native cursor from its current position to the target, then click once. */
  z.object({ t: z.literal("smooth_click"), x: unit, y: unit, button: z.enum(["left", "middle", "right", "back", "forward"]), seq: z.number().int().nonnegative() }),
  /** Cancel an in-progress smooth_click animation. */
  z.object({ t: z.literal("smooth_cancel") }),
]);
export type InputMessage = z.infer<typeof InputMessage>;

const BINARY_MOVE = 0x01;
const binaryBuf = new ArrayBuffer(9);
const binaryView = new DataView(binaryBuf);

/** Encode a mouse move as a 9-byte ArrayBuffer (1 byte tag + 2×float32). */
export function encodeBinaryMove(x: number, y: number): ArrayBuffer {
  binaryView.setUint8(0, BINARY_MOVE);
  binaryView.setFloat32(1, x, true);
  binaryView.setFloat32(5, y, true);
  return binaryBuf.slice(0);
}

/** Decode a binary mouse move. Returns null if the buffer isn't a binary move. */
export function decodeBinaryMove(data: ArrayBuffer): { t: "move"; x: number; y: number } | null {
  if (data.byteLength !== 9) return null;
  const view = new DataView(data);
  if (view.getUint8(0) !== BINARY_MOVE) return null;
  return { t: "move", x: view.getFloat32(1, true), y: view.getFloat32(5, true) };
}

export const TerminalMessage = z.discriminatedUnion("t", [
  z.object({ t: z.literal("data"), data: z.string().max(100_000) }),
  z.object({ t: z.literal("resize"), cols: z.number().int().min(20).max(500), rows: z.number().int().min(5).max(300) }),
]);
export type TerminalMessage = z.infer<typeof TerminalMessage>;
export type TerminalOutput = { t: "data"; data: string } | { t: "exit"; code: number };

/**
 * Browsers refuse data channel messages above 256 KB, and a long folder listing exceeds that. Long
 * JSON is split into parts marked "+" (more follows) and "." (last). JSON never starts with either.
 */
const PART = 60_000;

export function splitMessage(json: string): string[] {
  if (json.length <= PART) return [json];
  const parts: string[] = [];
  for (let i = 0; i < json.length; i += PART) parts.push((i + PART < json.length ? "+" : ".") + json.slice(i, i + PART));
  return parts;
}

export class MessageJoiner {
  #buffer = "";
  #limit: number;
  constructor(limit = 8_000_000) {
    this.#limit = limit;
  }
  /** Returns the complete message, or null while parts are still arriving. */
  push(part: string): string | null {
    const mark = part[0];
    if (mark !== "+" && mark !== ".") return part;
    if (this.#buffer.length + part.length > this.#limit) throw new Error("Message too long");
    this.#buffer += part.slice(1);
    if (mark === "+") return null;
    const whole = this.#buffer;
    this.#buffer = "";
    return whole;
  }
}
