import assert from "node:assert/strict";
import { test } from "node:test";
import { InputController } from "../src/native/input.ts";
import type { InputDriver } from "../src/native/types.ts";

function recorder() {
  const log: string[] = [];
  const driver: InputDriver = {
    move: (p) => log.push(`move ${p.x},${p.y}`), button: (p, b, d) => log.push(`${b} ${d ? "down" : "up"} ${p.x},${p.y}`),
    wheel: (x, y) => log.push(`wheel ${x},${y}`), key: (c, d) => log.push(`${c} ${d ? "down" : "up"}`), text: (t) => log.push(t), wake: () => log.push("wake"), block: () => {},
  };
  return { log, driver };
}

test("maps fractions onto the chosen monitor, including ones left of the main one", () => {
  const { log, driver } = recorder();
  const input = new InputController(driver, () => ({ x: -1920, y: 100, width: 1920, height: 1080 }));
  input.handle({ t: "move", x: 0, y: 0 });
  input.handle({ t: "move", x: 0.5, y: 0.5 });
  input.handle({ t: "move", x: 1, y: 1 });
  assert.deepEqual(log, ["move -1920,100", "move -960,640", "move -1,1179"]);
});

test("releases everything still held when the session ends", () => {
  const { log, driver } = recorder();
  const input = new InputController(driver, () => ({ x: 0, y: 0, width: 100, height: 100 }));
  input.handle({ t: "key", code: "ControlLeft", down: true });
  input.handle({ t: "key", code: "KeyA", down: true });
  input.handle({ t: "key", code: "KeyA", down: false });
  input.handle({ t: "button", x: 0.1, y: 0.1, button: "left", down: true });
  log.length = 0;
  input.release();
  input.release();
  assert.deepEqual(log, ["ControlLeft up", "left up 10,10"]);
});
