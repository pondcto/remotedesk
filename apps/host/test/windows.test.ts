import assert from "node:assert/strict";
import { test } from "node:test";
import koffi from "koffi";

// Runs against the real system, so it sticks to effects nobody at the keyboard would notice.
test("Windows driver", { skip: process.platform !== "win32" }, async (t) => {
  const { WindowsInput, processOwner } = await import("../src/native/windows.ts");
  const user32 = koffi.load("user32.dll");
  const GetAsyncKeyState = user32.func("int16 __stdcall GetAsyncKeyState(int key)");
  try { koffi.struct("POINT", { x: "long", y: "long" }); } catch {}
  const GetCursorPos = user32.func("bool __stdcall GetCursorPos(_Out_ POINT *point)");
  const input = new WindowsInput();
  const isDown = (vk: number) => (GetAsyncKeyState(vk) & 0x8000) !== 0;

  await t.test("keys go down and up", () => {
    const F24 = 0x87;
    input.key("F24", true);
    assert.equal(isDown(F24), true);
    input.key("F24", false);
    assert.equal(isDown(F24), false);
    input.key("NoSuchKey", true);
  });
  await t.test("absolute coordinates land on the requested pixel", () => {
    const before = { x: 0, y: 0 }, after = { x: 0, y: 0 };
    GetCursorPos(before);
    input.move(before);
    GetCursorPos(after);
    assert.ok(Math.abs(after.x - before.x) <= 1 && Math.abs(after.y - before.y) <= 1, JSON.stringify({ before, after }));
  });
  await t.test("waking the display leaves the pointer alone", () => {
    const before = { x: 0, y: 0 }, after = { x: 0, y: 0 };
    GetCursorPos(before);
    input.wake();
    GetCursorPos(after);
    assert.deepEqual(after, before);
  });
  await t.test("finds who runs a process", async () => {
    assert.equal(processOwner(process.pid, "self"), (await import("node:os")).userInfo().username);
    assert.equal(processOwner(4, "system"), "");
  });
});
