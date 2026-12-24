import koffi from "koffi";
import { KEYS } from "./keymap.ts";
import type { InputDriver, MouseButton, Point } from "./types.ts";

const user32 = koffi.load("user32.dll");
const kernel32 = koffi.load("kernel32.dll");
const advapi32 = koffi.load("advapi32.dll");

const MOUSEINPUT = koffi.struct("MOUSEINPUT", { dx: "long", dy: "long", mouseData: "uint32", dwFlags: "uint32", time: "uint32", dwExtraInfo: "uintptr" });
const KEYBDINPUT = koffi.struct("KEYBDINPUT", { wVk: "uint16", wScan: "uint16", dwFlags: "uint32", time: "uint32", dwExtraInfo: "uintptr" });
const INPUT = koffi.struct("INPUT", { type: "uint32", u: koffi.union({ mi: MOUSEINPUT, ki: KEYBDINPUT }) });

const SendInput = user32.func("uint32 __stdcall SendInput(uint32 count, INPUT *inputs, int size)");
const GetSystemMetrics = user32.func("int __stdcall GetSystemMetrics(int index)");
const BlockInput = user32.func("bool __stdcall BlockInput(bool block)");

const MOVE = 0x0001, ABSOLUTE = 0x8000, VIRTUAL_DESK = 0x4000, WHEEL = 0x0800, HWHEEL = 0x1000;
const BUTTONS: Record<MouseButton, [down: number, up: number, data: number]> = {
  left: [0x0002, 0x0004, 0], right: [0x0008, 0x0010, 0], middle: [0x0020, 0x0040, 0], back: [0x0080, 0x0100, 1], forward: [0x0080, 0x0100, 2],
};
const KEY_EXTENDED = 0x1, KEY_UP = 0x2, KEY_UNICODE = 0x4, KEY_SCANCODE = 0x8;
const WHEEL_NOTCH = 120;
/** Chrome reports about this many pixels for one notch of a wheel. */
const PIXELS_PER_NOTCH = 100;

interface MouseEntry { mi: { dx: number; dy: number; mouseData: number; dwFlags: number; time: number; dwExtraInfo: number } }
interface KeyEntry { ki: { wVk: number; wScan: number; dwFlags: number; time: number; dwExtraInfo: number } }
export interface WindowsSink { send(inputs: { type: number; u: MouseEntry | KeyEntry }[]): void; block(on: boolean): void }

const direct: WindowsSink = {
  // Windows silently drops input aimed at elevated windows when we aren't elevated, so a short count isn't fatal.
  send: (inputs) => void SendInput(inputs.length, inputs, koffi.sizeof(INPUT)),
  block: (on) => {
    if (!BlockInput(on) && on) throw new Error("Windows only allows blocking local input when the host app runs as administrator.");
  },
};
const mouse = (dwFlags: number, at?: Point, mouseData = 0) => {
  let dx = 0, dy = 0;
  if (at) {
    // 0..65535 across the whole virtual desktop, which covers every monitor.
    const [left, top, width, height] = [76, 77, 78, 79].map((i) => GetSystemMetrics(i)) as [number, number, number, number];
    dx = Math.round(((at.x - left) * 65535) / Math.max(1, width - 1));
    dy = Math.round(((at.y - top) * 65535) / Math.max(1, height - 1));
    dwFlags |= MOVE | ABSOLUTE | VIRTUAL_DESK;
  }
  return { type: 0, u: { mi: { dx, dy, mouseData: mouseData >>> 0, dwFlags, time: 0, dwExtraInfo: 0 } } };
};
const key = (wScan: number, dwFlags: number) => ({ type: 1, u: { ki: { wVk: 0, wScan, dwFlags, time: 0, dwExtraInfo: 0 } } });

export class WindowsInput implements InputDriver {
  #dx = 0;
  #dy = 0;
  #sink: WindowsSink;
  constructor(sink: WindowsSink = direct) {
    this.#sink = sink;
  }

  move(p: Point): void {
    this.#sink.send([mouse(0, p)]);
  }
  button(p: Point, button: MouseButton, down: boolean): void {
    const [press, release, data] = BUTTONS[button];
    this.#sink.send([mouse(down ? press : release, p, data)]);
  }
  wheel(dx: number, dy: number): void {
    // Trackpads send many tiny deltas; carry the remainder so slow scrolling still adds up.
    this.#dx += (dx / PIXELS_PER_NOTCH) * WHEEL_NOTCH;
    this.#dy -= (dy / PIXELS_PER_NOTCH) * WHEEL_NOTCH;
    const x = Math.trunc(this.#dx), y = Math.trunc(this.#dy);
    this.#dx -= x;
    this.#dy -= y;
    if (y) this.#sink.send([mouse(WHEEL, undefined, y)]);
    if (x) this.#sink.send([mouse(HWHEEL, undefined, x)]);
  }
  key(code: string, down: boolean): void {
    const scan = KEYS[code]?.[0] ?? -1;
    if (scan < 0) return;
    this.#sink.send([key(scan & 0xff, KEY_SCANCODE | (scan > 0xff ? KEY_EXTENDED : 0) | (down ? 0 : KEY_UP))]);
  }
  text(text: string): void {
    this.#sink.send([...Array(text.length).keys()].flatMap((i) => {
      const unit = text.charCodeAt(i);
      return [key(unit, KEY_UNICODE), key(unit, KEY_UNICODE | KEY_UP)];
    }));
  }
  wake(): void {
    this.#sink.send([mouse(MOVE)]); // By nothing at all: it counts as activity, and the pointer stays where it is.
  }
  block(on: boolean): void {
    this.#sink.block(on);
  }
}


// ---- monitors ----------------------------------------------------------------------------------

const DISPLAY_DEVICE = koffi.struct("DISPLAY_DEVICEW", {
  cb: "uint32", name: koffi.array("char16", 32, "String"), text: koffi.array("char16", 128, "String"), flags: "uint32",
  id: koffi.array("char16", 128, "String"), key: koffi.array("char16", 128, "String"),
});
const EnumDisplayDevicesW = user32.func("bool __stdcall EnumDisplayDevicesW(const char16 *device, uint32 index, _Inout_ DISPLAY_DEVICEW *info, uint32 flags)");

/** Whether any monitor is on. Windows keeps a desktop of the same size without one, but draws it differently. */
export function monitorOn(): boolean {
  const cb = koffi.sizeof(DISPLAY_DEVICE);
  for (let i = 0; i < 32; i++) {
    const adapter = { cb, name: "" };
    if (!EnumDisplayDevicesW(null, i, adapter, 0)) return false;
    if (EnumDisplayDevicesW(adapter.name, 0, { cb }, 0)) return true;
  }
  return false;
}

// ---- clipboard ---------------------------------------------------------------------------------

const RegisterClipboardFormatW = user32.func("uint32 __stdcall RegisterClipboardFormatW(const char16 *name)");
const IsClipboardFormatAvailable = user32.func("bool __stdcall IsClipboardFormatAvailable(uint32 format)");
const SECRET_FORMAT: number = RegisterClipboardFormatW("ExcludeClipboardContentFromMonitorProcessing");

/** Password managers set this marker so that clipboard tools leave what they copied alone. */
export const clipboardIsSecret = (): boolean => IsClipboardFormatAvailable(SECRET_FORMAT);

// ---- process owners ----------------------------------------------------------------------------

const OpenProcess = kernel32.func("void * __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)");
const CloseHandle = kernel32.func("bool __stdcall CloseHandle(void *handle)");
const OpenProcessToken = advapi32.func("bool __stdcall OpenProcessToken(void *process, uint32 access, _Out_ void **token)");
const GetTokenInformation = advapi32.func("bool __stdcall GetTokenInformation(void *token, int kind, _Out_ uint8 *info, uint32 size, _Out_ uint32 *needed)");
const LookupAccountSidW = advapi32.func("bool __stdcall LookupAccountSidW(const char16 *system, uintptr sid, _Out_ uint8 *name, _Inout_ uint32 *nameLen, _Out_ uint8 *domain, _Inout_ uint32 *domainLen, _Out_ int *use)");

const owners = new Map<string, string>();

/** Account a process runs as, or "" when we aren't allowed to ask, which is normal for system processes. */
export function processOwner(pid: number, startedKey: string): string {
  const cacheKey = `${pid}|${startedKey}`;
  const cached = owners.get(cacheKey);
  if (cached !== undefined) return cached;
  let name = "";
  const handle = OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, false, pid);
  if (handle) {
    const token = [null];
    if (OpenProcessToken(handle, 0x0008 /* TOKEN_QUERY */, token)) {
      // TOKEN_USER starts with a pointer to the SID, which lives in this same buffer.
      const info = Buffer.alloc(256);
      if (GetTokenInformation(token[0], 1, info, info.length, [0])) {
        const text = Buffer.alloc(512), domain = Buffer.alloc(512), length = [256];
        if (LookupAccountSidW(null, info.readBigUInt64LE(0), text, length, domain, [256], [0])) name = text.toString("utf16le", 0, length[0]! * 2);
      }
      CloseHandle(token[0]);
    }
    CloseHandle(handle);
  }
  if (owners.size > 5000) owners.clear();
  owners.set(cacheKey, name);
  return name;
}
