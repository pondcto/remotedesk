import { decodeChunk, encodeChunk, FILE_ACK_EVERY, FILE_CHUNK, FILE_WINDOW, type HostMessage } from "@remotemorrow/protocol";
import type { RemoteSession } from "./session";

export interface Transfer {
  id: number;
  name: string;
  direction: "to_remote" | "to_local";
  size: number;
  done: number;
  /** Bytes per second. */
  speed: number;
  state: "queued" | "active" | "paused" | "done" | "exists" | "failed" | "cancelled";
  error?: string;
}
/** Where downloaded bytes go: a real file when the browser allows it, otherwise the Downloads folder. */
export interface Sink { write(data: Uint8Array<ArrayBuffer>): Promise<void>; close(): Promise<void>; abort(): Promise<void> }

interface Job extends Transfer {
  start: () => Promise<void>;
  acked: number;
  wake: () => void;
  sink?: Sink;
  tail: Promise<void>;
  finalSize: number | null;
  sample: { at: number; done: number };
  retry?: () => void;
}

const PARALLEL = 2;
const BUFFER_HIGH = 4 * 1024 * 1024;

/** Queue of file copies in both directions, a couple at a time. */
export class FileTransfers {
  #session: RemoteSession;
  #jobs: Job[] = [];
  #nextId = 1;
  #listeners = new Set<() => void>();
  #view: Transfer[] = [];
  #scheduled = false;
  /** Called with the direction of each finished copy, so open folders can refresh. */
  onSettled: (direction: Transfer["direction"]) => void = () => {};

  constructor(session: RemoteSession) {
    this.#session = session;
  }
  subscribe = (l: () => void) => {
    this.#listeners.add(l);
    return () => void this.#listeners.delete(l);
  };
  get list(): Transfer[] {
    return this.#view;
  }
  /** Progress arrives thousands of times a second. Repaint a few times. */
  #changed(): void {
    if (this.#scheduled) return;
    this.#scheduled = true;
    setTimeout(() => {
      this.#scheduled = false;
      const now = performance.now();
      this.#view = this.#jobs.map((j) => {
        if (now - j.sample.at > 900) {
          j.speed = j.state === "active" ? ((j.done - j.sample.done) * 1000) / (now - j.sample.at) : 0;
          j.sample = { at: now, done: j.done };
        }
        const { id, name, direction, size, done, speed, state, error } = j;
        return { id, name, direction, size, done, speed, state, error };
      });
      this.#listeners.forEach((l) => l());
      if (this.#jobs.some((j) => j.state === "active")) this.#changed();
    }, 150);
  }

  #add(name: string, direction: Transfer["direction"], size: number, start: (job: Job) => Promise<void>): Job {
    const job: Job = {
      id: this.#nextId++, name, direction, size, done: 0, speed: 0, state: "queued", acked: 0, wake: () => {}, tail: Promise.resolve(), finalSize: null, sample: { at: 0, done: 0 },
      start: () => start(job),
    };
    this.#jobs.push(job);
    this.#next();
    return job;
  }
  #next(): void {
    while (this.#jobs.filter((j) => j.state === "active").length < PARALLEL) {
      const job = this.#jobs.find((j) => j.state === "queued");
      if (!job) break;
      job.state = "active";
      job.sample = { at: performance.now(), done: 0 };
      job.start().catch((err: Error) => this.#settle(job, err.message === "EXISTS" ? "exists" : "failed", err.message));
    }
    this.#changed();
  }
  #settle(job: Job, state: "done" | "exists" | "failed" | "cancelled", error?: string): void {
    if (!["active", "paused", "queued"].includes(job.state)) return;
    job.state = state;
    if (state === "failed") job.error = error;
    if (state === "done") this.#session.note(`${job.direction === "to_remote" ? "Sent" : "Received"} ${job.name}`);
    job.wake();
    if (state !== "done") void job.tail.then(() => job.sink?.abort()).catch(() => {});
    this.onSettled(job.direction);
    this.#next();
  }

  upload(file: File, dir: string, overwrite = false): void {
    const job = this.#add(file.name, "to_remote", file.size, async (j) => {
      await this.#session.call("file.upload", { id: j.id, dir, name: file.name, size: file.size, overwrite });
      await this.#pump(j, file);
    });
    job.retry = () => this.upload(file, dir, true);
  }

  async #pump(job: Job, file: File): Promise<void> {
    const channel = this.#session.fileChannel!;
    // Read ahead in larger blocks: a disk request per 64 KB would dominate the transfer.
    const BLOCK = FILE_CHUNK * 32;
    for (let start = 0; start < file.size; start += BLOCK) {
      const block = new Uint8Array(await file.slice(start, start + BLOCK).arrayBuffer());
      for (let i = 0; i < block.length; i += FILE_CHUNK) {
        const offset = start + i;
        while (job.state === "paused" || (job.state === "active" && (offset - job.acked >= FILE_WINDOW || channel.bufferedAmount > BUFFER_HIGH))) {
          await new Promise<void>((resolve) => {
            job.wake = resolve;
            if (job.state === "active") setTimeout(resolve, 20);
          });
        }
        if (job.state !== "active") return;
        channel.send(encodeChunk(job.id, offset, block.subarray(i, i + FILE_CHUNK)));
      }
    }
  }

  download(path: string, name: string, size: number, open: (overwrite: boolean) => Promise<Sink>, overwrite = false): void {
    const job = this.#add(name, "to_local", size, async (j) => {
      j.sink = await open(overwrite);
      const info = await this.#session.call("file.download", { id: j.id, path });
      j.size = info.size;
    });
    job.retry = () => this.download(path, name, size, open, true);
  }

  receive(frame: ArrayBuffer): void {
    const chunk = decodeChunk(frame);
    const job = chunk && this.#jobs.find((j) => j.id === chunk.id);
    if (!chunk || !job?.sink || !["active", "paused"].includes(job.state)) return;
    job.tail = job.tail.then(async () => {
      if (!["active", "paused"].includes(job.state)) return;
      if (chunk.offset !== job.done) throw new Error("The transfer arrived out of order.");
      await job.sink!.write(chunk.data as Uint8Array<ArrayBuffer>);
      job.done += chunk.data.length;
      if (job.done - job.acked >= FILE_ACK_EVERY) {
        job.acked = job.done;
        this.#session.sendFileMessage({ t: "file.ack", id: job.id, offset: job.done });
      }
      await this.#finishDownload(job);
      this.#changed();
    }).catch((err: Error) => {
      this.#session.sendFileMessage({ t: "file.cancel", id: job.id });
      this.#settle(job, "failed", err.message);
    });
  }
  async #finishDownload(job: Job): Promise<void> {
    if (job.finalSize === null || job.done !== job.finalSize || job.state === "done") return;
    await job.sink!.close();
    this.#settle(job, "done");
  }

  control(m: Extract<HostMessage, { t: `file.${string}` }>): void {
    const job = this.#jobs.find((j) => j.id === m.id);
    if (!job) return;
    if (m.t === "file.ack") {
      job.acked = job.done = m.offset;
      job.wake();
      this.#changed();
    } else if (m.t === "file.done") {
      // Can overtake the last bytes, which travel on another channel.
      job.finalSize = job.size = m.size;
      job.tail = job.tail.then(() => this.#finishDownload(job)).catch((err: Error) => this.#settle(job, "failed", err.message));
    } else if (m.t === "file.saved") {
      job.done = job.size;
      this.#settle(job, "done");
    } else this.#settle(job, "failed", m.error);
  }

  pause(id: number, paused: boolean): void {
    const job = this.#jobs.find((j) => j.id === id);
    if (!job || job.state !== (paused ? "active" : "paused")) return;
    job.state = paused ? "paused" : "active";
    if (paused) this.#next();
    if (job.direction === "to_local") this.#session.sendFileMessage({ t: paused ? "file.pause" : "file.resume", id });
    job.wake();
    this.#changed();
  }
  cancel(id: number): void {
    const job = this.#jobs.find((j) => j.id === id);
    if (!job || !["queued", "active", "paused"].includes(job.state)) return;
    this.#session.sendFileMessage({ t: "file.cancel", id });
    this.#settle(job, "cancelled");
  }
  overwrite(id: number): void {
    const job = this.#jobs.find((j) => j.id === id && j.state === "exists");
    if (!job) return;
    this.#jobs = this.#jobs.filter((j) => j !== job);
    job.retry?.();
  }
  clearFinished(): void {
    this.#jobs = this.#jobs.filter((j) => ["queued", "active", "paused"].includes(j.state));
    this.#changed();
  }
  stop(): void {
    for (const job of this.#jobs) this.#settle(job, "failed", "The session ended.");
  }
}

/** Browsers without file system access get an ordinary download once every byte is here. */
export async function blobSink(name: string): Promise<Sink> {
  let parts: BlobPart[] = [];
  return {
    write: async (data) => {
      parts.push(new Blob([data]));
      // Folding into one Blob lets the browser move the data out of memory.
      if (parts.length >= 256) parts = [new Blob(parts)];
    },
    close: async () => saveBlob(new Blob(parts), name),
    abort: async () => void (parts = []),
  };
}
export async function handleSink(dir: FileSystemDirectoryHandle, name: string, overwrite: boolean): Promise<Sink> {
  if (!overwrite && (await dir.getFileHandle(name).then(() => true, () => false))) throw new Error("EXISTS");
  const file = await dir.getFileHandle(name, { create: true });
  const stream = await file.createWritable();
  return { write: (data) => stream.write(data), close: () => stream.close(), abort: () => stream.abort() };
}
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
