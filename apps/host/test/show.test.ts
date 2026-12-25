import assert from "node:assert/strict";
import { createServer } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { askToShow } from "../src/show.ts";

const pipe = (name: string) => (process.platform === "win32" ? `\\\\.\\pipe\\rm-show-${name}-${process.pid}` : join(tmpdir(), `rm-show-${name}-${process.pid}`));

test("opening the app waits for the one under the service, which may still be starting", async () => {
  const name = pipe("late");
  const server = createServer((asked) => asked.on("error", () => {}).end());
  setTimeout(() => server.listen(name), 700);
  assert.equal(await askToShow(name, { runs: async () => true, atLeast: 100, atMost: 10_000 }), true);
  server.close();
});

test("opening the app gives up soon without the service, and at some point with it", async () => {
  const started = Date.now();
  assert.equal(await askToShow(pipe("none"), { runs: async () => false, atLeast: 300, atMost: 60_000 }), false);
  assert.equal(await askToShow(pipe("none"), { runs: async () => true, atLeast: 0, atMost: 600 }), false);
  assert.ok(Date.now() - started < 5000);
});
