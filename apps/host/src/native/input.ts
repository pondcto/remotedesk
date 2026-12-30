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

function cubicEaseInOut(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

export interface SmoothClickResult {
  done: boolean;
  /** Current cursor position as display fractions after the animation ended or was cancelled. */
  pos: { x: number; y: number };
}

/** One per session. Knows what it is holding down, so a dropped connection never leaves a key stuck. */
export class InputController {
  #driver: InputDriver;
  #bounds: () => Rect;
  #keys = new Set<string>();
  #buttons = new Map<MouseButton, Point>();
  /** Where this session last put the pointer, and when. */
  last: (Point & { at: number }) | null = null;
  #smoothCancel: (() => void) | null = null;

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

  #toUnit(p: Point): { x: number; y: number } {
    const b = this.#bounds();
    return { x: Math.max(0, Math.min(1, (p.x - b.x) / Math.max(1, b.width))), y: Math.max(0, Math.min(1, (p.y - b.y) / Math.max(1, b.height))) };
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
      case "smooth_click": case "smooth_cancel": break;
    }
  }

  release(): void {
    this.cancelSmooth();
    for (const code of this.#keys) this.#driver.key(code, false);
    for (const [button, at] of this.#buttons) this.#driver.button(at, button, false);
    this.#keys.clear();
    this.#buttons.clear();
  }

  cancelSmooth(): { x: number; y: number } {
    if (this.#smoothCancel) {
      this.#smoothCancel();
      this.#smoothCancel = null;
    }
    return this.cursorPosUnit();
  }

  cursorPosUnit(): { x: number; y: number } {
    const pos = this.#driver.getCursorPos?.();
    if (pos) return this.#toUnit(pos);
    if (this.last) return this.#toUnit(this.last);
    return { x: 0.5, y: 0.5 };
  }

  smoothClick(targetX: number, targetY: number, button: MouseButton): Promise<SmoothClickResult> {
    this.cancelSmooth();
    const target = this.#point({ x: targetX, y: targetY });
    const start = this.#driver.getCursorPos?.() ?? this.last ?? target;
    const dx = target.x - start.x;
    const dy = target.y - start.y;
    const distance = Math.hypot(dx, dy);

    if (distance < 3) {
      this.#driver.button(target, button, true);
      this.#driver.button(target, button, false);
      this.last = { ...target, at: Date.now() };
      return Promise.resolve({ done: true, pos: this.#toUnit(target) });
    }

    const duration = Math.max(80, Math.min(250, 80 + distance * 0.17));
    const stepMs = 8;

    return new Promise<SmoothClickResult>((resolve) => {
      let cancelled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const startTime = performance.now();

      this.#smoothCancel = () => {
        cancelled = true;
        if (timer !== null) clearTimeout(timer);
        timer = null;
        resolve({ done: false, pos: this.cursorPosUnit() });
      };

      const step = () => {
        if (cancelled) return;
        const elapsed = performance.now() - startTime;
        const t = Math.min(1, elapsed / duration);
        const eased = cubicEaseInOut(t);
        const x = Math.round(start.x + dx * eased);
        const y = Math.round(start.y + dy * eased);
        this.#driver.move({ x, y });
        this.last = { x, y, at: Date.now() };

        if (t < 1) {
          timer = setTimeout(step, stepMs);
        } else {
          this.#smoothCancel = null;
          this.#driver.move(target);
          this.#driver.button(target, button, true);
          this.#driver.button(target, button, false);
          this.last = { ...target, at: Date.now() };
          resolve({ done: true, pos: this.#toUnit(target) });
        }
      };
      step();
    });
  }
}
