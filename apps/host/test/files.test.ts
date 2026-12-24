import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { decodeChunk, encodeChunk, FILE_CHUNK, type HostMessage } from "@remotemorrow/protocol";
import { list, makeDir, renameEntry, safeName, Transfers, trashable } from "../src/files.ts";

let dir: string;
before(async () => { dir = await mkdtemp(join(tmpdir(), "rm-files-")); });
after(() => rm(dir, { recursive: true, force: true }));

function rig() {
  const messages: HostMessage[] = [], frames: ArrayBuffer[] = [], finished: string[] = [];
  const transfers = new Transfers({ send: (m) => messages.push(m), frame: (f) => frames.push(f), finished: (n, d) => finished.push(`${d} ${n}`) });
  const until = async (t: HostMessage["t"]) => {
    for (let i = 0; i < 300; i++) {
      const m = messages.find((x) => x.t === t);
      if (m) return m;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`no ${t}: ${JSON.stringify(messages)}`);
  };
  return { transfers, messages, frames, finished, until };
}
const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31) % 251);

test("uploads land whole, under the right name, with no leftovers", async () => {
  const { transfers, until, finished } = rig();
  const data = bytes(FILE_CHUNK * 3 + 17);
  await transfers.upload(1, dir, "up.bin", data.length, false);
  for (let o = 0; o < data.length; o += FILE_CHUNK) transfers.chunk(encodeChunk(1, o, data.subarray(o, o + FILE_CHUNK)));
  await until("file.saved");
  assert.deepEqual(new Uint8Array(await readFile(join(dir, "up.bin"))), data);
  assert.ok(!(await readdir(dir)).some((n) => n.includes("partial")));
  assert.deepEqual(finished, ["received up.bin"]);
  await assert.rejects(rig().transfers.upload(2, dir, "up.bin", 1, false), /EXISTS/);
  const empty = rig();
  await empty.transfers.upload(3, dir, "empty.txt", 0, false);
  await empty.until("file.saved");
  assert.equal((await readFile(join(dir, "empty.txt"))).length, 0);
});

test("gaps, overruns and cancels leave the existing file untouched", async () => {
  await writeFile(join(dir, "keep.txt"), "original");
  const gap = rig();
  await gap.transfers.upload(1, dir, "keep.txt", 100, true);
  gap.transfers.chunk(encodeChunk(1, 10, bytes(5)));
  await gap.until("file.error");
  const over = rig();
  await over.transfers.upload(1, dir, "keep.txt", 3, true);
  over.transfers.chunk(encodeChunk(1, 0, bytes(5)));
  await over.until("file.error");
  const cancelled = rig();
  await cancelled.transfers.upload(1, dir, "keep.txt", 100, true);
  cancelled.transfers.chunk(encodeChunk(1, 0, bytes(5)));
  await cancelled.transfers.cancelAll();
  assert.equal(await readFile(join(dir, "keep.txt"), "utf8"), "original");
  assert.ok(!(await readdir(dir)).some((n) => n.includes("partial")));
});

test("downloads arrive in order, stop at the window, pause and resume", async () => {
  const data = bytes(10 * 1024 * 1024);
  await writeFile(join(dir, "big.bin"), data);
  const { transfers, frames, until } = rig();
  assert.deepEqual(await transfers.download(5, join(dir, "big.bin")), { size: data.length, name: "big.bin" });
  const settle = async () => {
    for (let last = -1; last !== frames.length;) {
      last = frames.length;
      await new Promise((r) => setTimeout(r, 80));
    }
  };
  await settle();
  const received = () => frames.reduce((n, f) => n + decodeChunk(f)!.data.length, 0);
  assert.ok(received() < data.length, "waits for acknowledgement");
  transfers.pause(5, true);
  transfers.ack(5, received());
  const paused = frames.length;
  await settle();
  assert.equal(frames.length, paused);
  transfers.pause(5, false);
  await until("file.done");
  assert.ok(Buffer.concat(frames.map((f) => decodeChunk(f)!.data)).equals(Buffer.from(data)));
});

test("names and paths can't escape", async () => {
  for (const name of ["..", "../x", "a/b", "", "a\0"]) assert.throws(() => safeName(name), /isn't allowed/, name);
  if (process.platform === "win32") for (const name of ["a\\b", "x:stream", "CON", "nul.txt", "trail."]) assert.throws(() => safeName(name), /isn't allowed/, name);
  await assert.rejects(list("relative/path"), /full path/);
  await assert.rejects(trashable(process.platform === "win32" ? "C:\\" : "/"), /can't be deleted/);
});

test("folders list first, and renames never overwrite", async () => {
  await makeDir(join(dir, "zeta"));
  await writeFile(join(dir, "a.txt"), "a");
  const listing = await list(dir);
  assert.equal(listing.entries[0]!.name, "zeta");
  await assert.rejects(renameEntry(join(dir, "a.txt"), "zeta"), /already exists/);
  await renameEntry(join(dir, "a.txt"), "A.txt");
});
