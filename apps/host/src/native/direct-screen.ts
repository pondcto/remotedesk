import { spawn, type ChildProcess } from "node:child_process";
import type { PointerShape } from "@remotemorrow/protocol";
import type { Rect } from "./input.ts";

/** Changed rows of a screen, as I420. `last` says that the picture is complete with them. */
export interface Pixels { width: number; height: number; y: number; rows: number; last: boolean; data: ArrayBuffer }
/** Where the pointer is on this screen. The shape is there only when it changed. */
export type PointerNews = { x: number; y: number } | ({ x: number; y: number } & PointerShape);
export interface ScreenEvents {
  pixels(pixels: Pixels): void;
  pointer(news: PointerNews): void;
  /** The helper doesn't work on this computer. */
  failed(): void;
}
const HEADER = 20;
const TRIES = 3;

/** Reads what the helper writes: five numbers, then rows of a picture, or text when the first number is 0. */
export function screenReader(on: Pick<ScreenEvents, "pixels" | "pointer">): (data: Buffer) => void {
  const header = Buffer.alloc(HEADER);
  let body: Buffer | null = null, filled = 0;
  return (data) => {
    for (let at = 0; at < data.length;) {
      const target = body ?? header;
      const take = Math.min(target.length - filled, data.length - at);
      data.copy(target, filled, at, at + take);
      at += take;
      filled += take;
      if (filled < target.length) return;
      filled = 0;
      const [width, height, y, rows, last] = [0, 4, 8, 12, 16].map((o) => header.readUInt32LE(o)) as [number, number, number, number, number];
      if (!body) body = Buffer.from(new ArrayBuffer(width ? (width * rows * 3) / 2 : height));
      else {
        if (width) on.pixels({ width, height, y, rows, last: last === 1, data: body.buffer as ArrayBuffer });
        else on.pointer(JSON.parse(body.toString("utf8")) as PointerNews);
        body = null;
      }
    }
  };
}

/** Pictures from the C# helper. It sees changes sooner than the engine's own capture, and also the screens that one can't. */
export class DirectScreen {
  #command: string[];
  #on: ScreenEvents;
  #child: ChildProcess | null = null;
  #stopped = false;
  #failures = 0;
  #drawPointer = true;

  constructor(exe: string, area: Rect, fps: number, on: ScreenEvents) {
    this.#command = [exe, "capture", ...[area.x, area.y, area.width, area.height, fps].map((n) => String(Math.round(n)))];
    this.#on = on;
    this.#start();
  }

  #start(): void {
    const child = spawn(this.#command[0]!, this.#command.slice(1), { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    this.#child = child;
    child.stdin!.on("error", () => {});
    child.stdout!.on("data", screenReader({
      pixels: (pixels) => {
        this.#failures = 0;
        if (!this.#stopped) this.#on.pixels(pixels);
      },
      pointer: (news) => this.#stopped || this.#on.pointer(news),
    }));
    if (!this.#drawPointer) this.#tell();
    const again = () => {
      if (this.#child !== child) return;
      this.#child = null;
      if (this.#stopped) return;
      if (++this.#failures >= TRIES) return this.#on.failed();
      setTimeout(() => this.#stopped || this.#start(), 500);
    };
    child.once("error", again);
    child.once("close", again);
  }
  #tell(): void {
    this.#child?.stdin!.write(`pointer ${this.#drawPointer ? 1 : 0}\n`);
  }
  /** Whether the pointer is part of the picture, which it is at first. */
  drawPointer(on: boolean): void {
    if (this.#drawPointer === on) return;
    this.#drawPointer = on;
    this.#tell();
  }
  stop(): void {
    this.#stopped = true;
    this.#child?.stdin!.end();
    this.#child?.kill();
    this.#child = null;
  }
}
