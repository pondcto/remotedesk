import { spawn, type ChildProcess } from "node:child_process";
import type { Rect } from "./input.ts";

/** Changed rows of a screen, as RGBA. */
export interface Pixels { width: number; height: number; y: number; data: ArrayBuffer }
const HEADER = 16;

/** Pictures from the C# helper, for screens the engine can't capture by itself. */
export class DirectScreen {
  #command: string[];
  #onPixels: (pixels: Pixels) => void;
  #child: ChildProcess | null = null;
  #stopped = false;

  constructor(exe: string, area: Rect, fps: number, onPixels: (pixels: Pixels) => void) {
    this.#command = [exe, "capture", ...[area.x, area.y, area.width, area.height, fps].map((n) => String(Math.round(n)))];
    this.#onPixels = onPixels;
    this.#start();
  }

  #start(): void {
    const child = spawn(this.#command[0]!, this.#command.slice(1), { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    this.#child = child;
    const header = Buffer.alloc(HEADER);
    let body: Buffer | null = null, filled = 0;
    child.stdout!.on("data", (data: Buffer) => {
      for (let at = 0; at < data.length;) {
        const target = body ?? header;
        const take = Math.min(target.length - filled, data.length - at);
        data.copy(target, filled, at, at + take);
        at += take;
        filled += take;
        if (filled < target.length) return;
        filled = 0;
        const [width, height, y, rows] = [0, 4, 8, 12].map((o) => header.readUInt32LE(o)) as [number, number, number, number];
        if (!body) body = Buffer.from(new ArrayBuffer(width * rows * 4));
        else {
          if (!this.#stopped) this.#onPixels({ width, height, y, data: body.buffer as ArrayBuffer });
          body = null;
        }
      }
    });
    child.stdin!.on("error", () => {});
    const again = () => {
      if (this.#child !== child) return;
      this.#child = null;
      if (!this.#stopped) setTimeout(() => this.#stopped || this.#start(), 500);
    };
    child.once("error", again);
    child.once("close", again);
  }
  stop(): void {
    this.#stopped = true;
    this.#child?.stdin!.end();
    this.#child?.kill();
    this.#child = null;
  }
}
