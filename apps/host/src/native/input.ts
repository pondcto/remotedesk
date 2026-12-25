import { InputMessage } from "@remotemorrow/protocol";
import type { InputDriver, MouseButton, Point } from "./types.ts";

export interface Rect { x: number; y: number; width: number; height: number }

export async function createDriver(): Promise<InputDriver> {
  switch (process.platform) {
    case "win32": return new (await import("./windows.ts")).WindowsInput();
    case "darwin": return new (await import("./macos.ts")).MacInput();
    default: return new (await import("./linux.ts")).LinuxInput();
  }
}

/** One per session. Knows what it is holding down, so a dropped connection never leaves a key stuck. */
export class InputController {
  #driver: InputDriver;
  #bounds: () => Rect;
  #keys = new Set<string>();
  #buttons = new Map<MouseButton, Point>();
  /** Where this session last put the pointer, and when. */
  last: (Point & { at: number }) | null = null;

  constructor(driver: InputDriver, bounds: () => Rect) {
    this.#driver = driver;
    this.#bounds = bounds;
  }

  #point(m: Point): Point {
    const b = this.#bounds();
    const p = { x: b.x + Math.min(b.width - 1, Math.round(m.x * b.width)), y: b.y + Math.min(b.height - 1, Math.round(m.y * b.height)) };
    this.last = { ...p, at: Date.now() };
    return p;
  }

  handle(message: InputMessage): void {
    switch (message.t) {
      case "move": return this.#driver.move(this.#point(message));
      case "button": {
        const p = this.#point(message);
        if (message.down) this.#buttons.set(message.button, p);
        else this.#buttons.delete(message.button);
        return this.#driver.button(p, message.button, message.down);
      }
      case "wheel": return this.#driver.wheel(message.dx, message.dy);
      case "key":
        if (message.down) this.#keys.add(message.code);
        else this.#keys.delete(message.code);
        return this.#driver.key(message.code, message.down);
      case "text": return this.#driver.text(message.text);
      case "release": return this.release();
    }
  }

  release(): void {
    for (const code of this.#keys) this.#driver.key(code, false);
    for (const [button, at] of this.#buttons) this.#driver.button(at, button, false);
    this.#keys.clear();
    this.#buttons.clear();
  }
}
