import { spawn } from "node:child_process";
import koffi, { type KoffiFunc } from "koffi";
import { KEYS } from "./keymap.ts";
import type { InputDriver, MouseButton, Point } from "./types.ts";

const BUTTON: Record<MouseButton, number> = { left: 1, middle: 2, right: 3, back: 8, forward: 9 };
const PIXELS_PER_NOTCH = 100;

/** X11 through the XTest extension. Wayland deliberately has no equivalent an ordinary app may use. */
export class LinuxInput implements InputDriver {
  #display: unknown;
  #x: Record<"motion" | "button" | "key" | "flush" | "keycode" | "keysym", KoffiFunc<(...args: any[]) => any>>;
  #dx = 0;
  #dy = 0;

  #root: unknown;
  #queryPointer: KoffiFunc<(...args: any[]) => any>;

  constructor() {
    const x11 = koffi.load("libX11.so.6");
    const xtst = koffi.load("libXtst.so.6");
    this.#display = x11.func("void *XOpenDisplay(const char *name)")(null);
    if (!this.#display) throw new Error("No X11 display is available. Remote control needs an X11 session.");
    this.#root = x11.func("unsigned long XDefaultRootWindow(void *display)")(this.#display);
    this.#queryPointer = x11.func("int XQueryPointer(void *display, unsigned long window, _Out_ unsigned long *root, _Out_ unsigned long *child, _Out_ int *rootX, _Out_ int *rootY, _Out_ int *winX, _Out_ int *winY, _Out_ unsigned int *mask)");
    this.#x = {
      motion: xtst.func("int XTestFakeMotionEvent(void *display, int screen, int x, int y, unsigned long delay)"),
      button: xtst.func("int XTestFakeButtonEvent(void *display, unsigned int button, int down, unsigned long delay)"),
      key: xtst.func("int XTestFakeKeyEvent(void *display, unsigned int key, int down, unsigned long delay)"),
      flush: x11.func("int XFlush(void *display)"),
      keycode: x11.func("uint8 XKeysymToKeycode(void *display, unsigned long keysym)"),
      keysym: x11.func("unsigned long XkbKeycodeToKeysym(void *display, uint8 key, int group, int level)"),
    };
  }
  move(p: Point): void {
    this.#x.motion(this.#display, -1, Math.round(p.x), Math.round(p.y), 0);
    this.#x.flush(this.#display);
  }
  button(p: Point, button: MouseButton, down: boolean): void {
    this.move(p);
    this.#x.button(this.#display, BUTTON[button], down ? 1 : 0, 0);
    this.#x.flush(this.#display);
  }
  wheel(dx: number, dy: number): void {
    this.#dx += dx / PIXELS_PER_NOTCH;
    this.#dy += dy / PIXELS_PER_NOTCH;
    const click = (button: number, times: number) => {
      for (let i = 0; i < Math.min(times, 50); i++) for (const down of [1, 0]) this.#x.button(this.#display, button, down, 0);
    };
    const x = Math.trunc(this.#dx), y = Math.trunc(this.#dy);
    this.#dx -= x;
    this.#dy -= y;
    click(y > 0 ? 5 : 4, Math.abs(y));
    click(x > 0 ? 7 : 6, Math.abs(x));
    this.#x.flush(this.#display);
  }
  key(code: string, down: boolean): void {
    const evdev = KEYS[code]?.[2] ?? -1;
    if (evdev < 0) return;
    this.#x.key(this.#display, evdev + 8, down ? 1 : 0, 0); // X11 key codes are evdev codes plus 8.
    this.#x.flush(this.#display);
  }
  text(text: string): void {
    const shift = KEYS.ShiftLeft![2] + 8;
    for (const char of text) {
      const point = char.codePointAt(0)!;
      const keysym = char === "\n" ? 0xff0d : point < 0x100 ? point : 0x01000000 + point;
      const key = this.#x.keycode(this.#display, keysym);
      if (!key) continue; // Not on the remote layout.
      const shifted = Number(this.#x.keysym(this.#display, key, 0, 0)) !== keysym;
      if (shifted) this.#x.key(this.#display, shift, 1, 0);
      for (const down of [1, 0]) this.#x.key(this.#display, key, down, 0);
      if (shifted) this.#x.key(this.#display, shift, 0, 0);
    }
    this.#x.flush(this.#display);
  }
  wake(): void {
    spawn("xset", ["dpms", "force", "on"], { stdio: "ignore" }).on("error", () => {});
  }
  block(on: boolean): void {
    if (on) throw new Error("Blocking local input isn't available on Linux.");
  }
  getCursorPos(): Point | null {
    const rootX = [0], rootY = [0];
    this.#queryPointer(this.#display, this.#root, [0], [0], rootX, rootY, [0], [0], [0]);
    return { x: rootX[0]!, y: rootY[0]! };
  }
}
