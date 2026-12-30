import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { actionCommand, endProcess, events, processes, restartProcess, specs, StatsSampler } from "../src/system.ts";
import { Terminal } from "../src/terminal.ts";

test("power actions map to the right commands", () => {
  assert.deepEqual(actionCommand("restart", "win32")[1].slice(0, 3), ["/r", "/t", "5"]);
  assert.deepEqual(actionCommand("restart", "linux"), ["systemctl", ["reboot"]]);
  assert.throws(() => actionCommand("safe_mode", "linux"), /isn't available/);
});

test("lists, restarts and ends a process", { timeout: 25_000 }, async () => {
  const marker = `rm-test-${process.pid}`;
  const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},20000)", marker], { stdio: "ignore" });
  const exited = new Promise((r) => child.once("exit", r));
  await new Promise((r) => child.once("spawn", r));
  let mine = (await processes()).find((p) => p.pid === child.pid);
  assert.ok(mine && mine.restartable && mine.user, JSON.stringify(mine));
  await restartProcess(child.pid!);
  await exited;
  const si = (await import("systeminformation")).default;
  await new Promise((r) => setTimeout(r, 1200));
  const again = (await si.processes()).list.find((p) => p.name.startsWith("node") && p.command.includes(marker) && p.pid !== child.pid);
  assert.ok(again, "came back with the same arguments");
  await endProcess(again.pid);
  await assert.rejects(endProcess(process.pid), /host process itself/);
});

test("statistics, specifications and logs", { timeout: 40_000 }, async () => {
  const sampler = new StatsSampler();
  sampler.get();
  const [sections, log] = await Promise.all([specs(), events("system")]);
  assert.ok(sections.some((s) => s.title === "Processor" && s.rows.length));
  assert.ok(log.length && !Number.isNaN(Date.parse(log[0]!.time)));
  const stats = sampler.get();
  assert.ok(stats.cpu >= 0 && stats.cpu <= 100 && stats.memUsed > 0 && stats.memUsed < stats.memTotal);
});

test("terminal echoes, resizes and reports exit", { timeout: 25_000 }, async () => {
  let out = "";
  const exited = new Promise<number>((resolve) => {
    const terminal = new Terminal((m) => (m.t === "data" ? (out += m.data) : resolve(m.code)));
    terminal.open(80, 24);
    terminal.handle({ t: "resize", cols: 100, rows: 30 });
    terminal.handle({ t: "data", data: process.platform === "win32" ? "echo ('ok'+(6*7)); exit 3\r" : "echo ok$((6*7)); exit 3\r" });
  });
  assert.equal(await exited, 3);
  assert.match(out, /ok42/);
});
