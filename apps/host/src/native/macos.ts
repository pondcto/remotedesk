import { spawn } from "node:child_process";
import koffi from "koffi";
import { KEYS } from "./keymap.ts";
import type { InputDriver, MouseButton, Point } from "./types.ts";

const cg = koffi.load("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices");
const cf = koffi.load("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation");
koffi.struct("CGPoint", { x: "double", y: "double" });

const CGEventCreate = cg.func("void *CGEventCreate(void *source)");
const CGEventGetLocation = cg.func("CGPoint CGEventGetLocation(void *event)");
const CGEventCreateMouseEvent = cg.func("void *CGEventCreateMouseEvent(void *source, uint32 type, CGPoint at, uint32 button)");
const CGEventCreateKeyboardEvent = cg.func("void *CGEventCreateKeyboardEvent(void *source, uint16 key, bool down)");
const CGEventCreateScrollWheelEvent2 = cg.func("void *CGEventCreateScrollWheelEvent2(void *source, uint32 units, uint32 count, int32 w1, int32 w2, int32 w3)");
const CGEventKeyboardSetUnicodeString = cg.func("void CGEventKeyboardSetUnicodeString(void *event, unsigned long length, const uint16 *text)");
const CGEventSetFlags = cg.func("void CGEventSetFlags(void *event, uint64 flags)");
const CGEventSetIntegerValueField = cg.func("void CGEventSetIntegerValueField(void *event, uint32 field, int64 value)");
const CGEventPost = cg.func("void CGEventPost(uint32 tap, void *event)");
const CFRelease = cf.func("void CFRelease(void *ref)");

const FLAGS: Record<string, number> = {
  ShiftLeft: 0x20000, ShiftRight: 0x20000, ControlLeft: 0x40000, ControlRight: 0x40000, AltLeft: 0x80000, AltRight: 0x80000, MetaLeft: 0x100000, MetaRight: 0x100000,
};
const BUTTON: Record<MouseButton, number> = { left: 0, right: 1, middle: 2, back: 3, forward: 4 };
const CLICK_STATE = 1;
const DOUBLE_CLICK_MS = 500;

function post(event: unknown, flags = 0): void {
  if (!event) return;
  if (flags) CGEventSetFlags(event, flags);
  CGEventPost(0, event);
  CFRelease(event);
}

export class MacInput implements InputDriver {
  #held = new Set<string>();
  #dragging: MouseButton | null = null;
  #lastClick = { at: 0, x: 0, y: 0, button: "left" as MouseButton, count: 0 };

  #flags(): number {
    return [...this.#held].reduce((all, code) => all | (FLAGS[code] ?? 0), 0);
  }
  move(p: Point): void {
    // macOS wants "dragged" events while a button is held, or windows don't follow the pointer.
    const type = this.#dragging === null ? 5 : this.#dragging === "left" ? 6 : this.#dragging === "right" ? 7 : 27;
    post(CGEventCreateMouseEvent(null, type, p, BUTTON[this.#dragging ?? "left"]), this.#flags());
  }
  button(p: Point, button: MouseButton, down: boolean): void {
    const last = this.#lastClick;
    if (down) {
      const repeat = Date.now() - last.at < DOUBLE_CLICK_MS && last.button === button && Math.hypot(p.x - last.x, p.y - last.y) < 5;
      this.#lastClick = { at: Date.now(), x: p.x, y: p.y, button, count: repeat ? last.count + 1 : 1 };
    }
    const type = button === "left" ? (down ? 1 : 2) : button === "right" ? (down ? 3 : 4) : down ? 25 : 26;
    const event = CGEventCreateMouseEvent(null, type, p, BUTTON[button]);
    if (event) CGEventSetIntegerValueField(event, CLICK_STATE, this.#lastClick.count);
    post(event, this.#flags());
    this.#dragging = down ? button : null;
  }
  wheel(dx: number, dy: number): void {
    post(CGEventCreateScrollWheelEvent2(null, 0, 2, -Math.round(dy), -Math.round(dx), 0));
  }
  key(code: string, down: boolean): void {
    const key = KEYS[code]?.[1] ?? -1;
    if (key < 0) return;
    if (down) this.#held.add(code);
    else this.#held.delete(code);
    post(CGEventCreateKeyboardEvent(null, key, down), this.#flags());
  }
  text(text: string): void {
    for (let i = 0; i < text.length; i += 20) {
      const units = Uint16Array.from(text.slice(i, i + 20), (c) => c.charCodeAt(0));
      for (const down of [true, false]) {
        const event = CGEventCreateKeyboardEvent(null, 0, down);
        if (event) CGEventKeyboardSetUnicodeString(event, units.length, units);
        post(event);
      }
    }
  }
  wake(): void {
    spawn("caffeinate", ["-u", "-t", "2"], { stdio: "ignore" }).on("error", () => {});
  }
  block(on: boolean): void {
    if (on) throw new Error("macOS doesn't let apps block the local keyboard and mouse.");
  }
  getCursorPos(): Point | null {
    const event = CGEventCreate(null);
    if (!event) return null;
    const pt = CGEventGetLocation(event);
    CFRelease(event);
    return { x: Math.round(pt.x), y: Math.round(pt.y) };
  }
}
