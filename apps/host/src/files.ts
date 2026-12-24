import { constants, type FileHandle, access, lstat, mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, parse, resolve } from "node:path";
import {
  decodeChunk, encodeChunk, FILE_ACK_EVERY, FILE_CHUNK, FILE_WINDOW, type DirListing, type FileEntry, type HostMessage, type Place,
} from "@remotemorrow/protocol";

const MAX_ENTRIES = 5000;
const PARTIAL = ".rm-partial";

/** Shown to the viewer as-is. */
export class UserError extends Error {}

export function describe(err: unknown): string {
  if (err instanceof UserError) return err.message;
  const code = (err as NodeJS.ErrnoException)?.code;
  const known: Record<string, string> = {
    ENOENT: "That file or folder no longer exists.", EACCES: "The remote account doesn't have permission.", EPERM: "The remote account doesn't have permission.",
    EBUSY: "Another program is using that file.", ENOSPC: "The remote disk is full.", EEXIST: "Something with that name already exists.",
    ENOTDIR: "That isn't a folder.", EISDIR: "That's a folder, not a file.", ENOTEMPTY: "The folder isn't empty.",
  };
  return (code && known[code]) || (err instanceof Error ? err.message : String(err));
}

function absolute(path: string): string {
  if (!isAbsolute(path) || path.includes("\0")) throw new UserError("Use a full path.");
  return resolve(normalize(path));
}

/** A single path component, so an upload can't be steered outside the folder it was sent to. */
export function safeName(name: string): string {
  const bad = process.platform === "win32" ? /[<>:"/\\|?*\x00-\x1f]|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i : /[/\0]/;
  if (!name.trim() || name === "." || name === ".." || bad.test(name)) throw new UserError("That name isn't allowed on the remote computer.");
  return name;
}

async function drives(): Promise<Place[]> {
  if (process.platform !== "win32") return [{ name: "Computer", path: "/" }];
  const letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((l) => `${l}:\\`);
  const present = await Promise.all(letters.map((d) => access(d).then(() => true, () => false)));
  return letters.filter((_, i) => present[i]).map((d) => ({ name: `Drive ${d.slice(0, 2)}`, path: d }));
}

export async function places(): Promise<{ home: string; places: Place[] }> {
  const home = homedir();
  const usual = ["Desktop", "Documents", "Downloads", "Pictures"].map((name) => ({ name, path: join(home, name) }));
  const present = await Promise.all(usual.map((p) => access(p.path).then(() => true, () => false)));
  return { home, places: [{ name: "Home", path: home }, ...usual.filter((_, i) => present[i]), ...(await drives())] };
}

export async function list(input: string): Promise<DirListing> {
  const path = absolute(input);
  const names = await readdir(path, { withFileTypes: true });
  const entries = await Promise.all(names.slice(0, MAX_ENTRIES).map(async (e): Promise<FileEntry> => {
    // Broken links and locked system files still belong in the listing.
    const info = await stat(join(path, e.name)).catch(() => lstat(join(path, e.name)).catch(() => null));
    return { name: e.name, dir: info?.isDirectory() ?? e.isDirectory(), size: info?.isFile() ? info.size : 0, modified: info ? Math.round(info.mtimeMs) : 0 };
  }));
  entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  return { path, parent: parse(path).root === path ? null : dirname(path), entries, truncated: names.length > MAX_ENTRIES };
}

export async function makeDir(path: string): Promise<void> {
  const target = absolute(path);
  safeName(basename(target));
  await mkdir(target);
}

export async function renameEntry(path: string, name: string): Promise<void> {
  const from = absolute(path);
  const to = join(dirname(from), safeName(name));
  // rename() silently replaces an existing file, which nobody asked for.
  if (from.toLowerCase() !== to.toLowerCase() && (await exists(to))) throw new UserError("Something with that name already exists.");
  await rename(from, to);
}

export async function trashable(path: string): Promise<string> {
  const target = absolute(path);
  if (parse(target).root === target || target === homedir()) throw new UserError("That folder can't be deleted.");
  await lstat(target);
  return target;
}

const exists = (path: string) => access(path, constants.F_OK).then(() => true, () => false);

interface Outgoing { kind: "out"; file: FileHandle; name: string; size: number; acked: number; paused: boolean; cancelled: boolean; wake: () => void }
interface Incoming { kind: "in"; file: FileHandle; name: string; size: number; received: number; reported: number; partial: string; target: string; tail: Promise<void>; failed: boolean }

export interface TransferLink {
  send(message: HostMessage): void;
  frame(data: ArrayBuffer): void;
  finished(name: string, direction: "sent" | "received", bytes: number): void;
}

/** One session's file copies in both directions. Ids are chosen by the viewer. */
export class Transfers {
  #link: TransferLink;
  #active = new Map<number, Outgoing | Incoming>();
  constructor(link: TransferLink) {
    this.#link = link;
  }
  get busy(): boolean {
    return this.#active.size > 0;
  }

  #claim(id: number): void {
    if (this.#active.has(id)) throw new UserError("That transfer is already running.");
    if (this.#active.size >= 8) throw new UserError("Too many transfers at once.");
  }

  async download(id: number, path: string): Promise<{ size: number; name: string }> {
    this.#claim(id);
    const target = absolute(path);
    const file = await open(target, "r");
    const info = await file.stat();
    if (!info.isFile()) {
      await file.close();
      throw new UserError("Only files can be downloaded. Open the folder and pick files inside it.");
    }
    const t: Outgoing = { kind: "out", file, name: basename(target), size: info.size, acked: 0, paused: false, cancelled: false, wake: () => {} };
    this.#active.set(id, t);
    // Let the reply with the name and size leave first.
    setImmediate(() => void this.#pump(id, t));
    return { size: info.size, name: t.name };
  }

  async #pump(id: number, t: Outgoing): Promise<void> {
    let offset = 0;
    try {
      const buffer = Buffer.alloc(FILE_CHUNK);
      while (!t.cancelled) {
        if (t.paused || offset - t.acked >= FILE_WINDOW) {
          await new Promise<void>((r) => (t.wake = r));
          continue;
        }
        const { bytesRead } = await t.file.read(buffer, 0, FILE_CHUNK, offset);
        if (!bytesRead) break;
        this.#link.frame(encodeChunk(id, offset, buffer.subarray(0, bytesRead)));
        offset += bytesRead;
      }
      if (!t.cancelled) {
        this.#link.send({ t: "file.done", id, size: offset });
        this.#link.finished(t.name, "sent", offset);
      }
    } catch (err) {
      this.#link.send({ t: "file.error", id, error: describe(err) });
    } finally {
      this.#active.delete(id);
      await t.file.close().catch(() => {});
    }
  }

  async upload(id: number, dir: string, name: string, size: number, overwrite: boolean): Promise<{ path: string }> {
    this.#claim(id);
    const target = join(absolute(dir), safeName(name));
    if (!overwrite && (await exists(target))) throw new UserError("EXISTS");
    // Written beside the target and renamed at the end, so an interrupted copy never replaces a good file.
    const partial = `${target}.${id}${PARTIAL}`;
    const file = await open(partial, "w");
    const t: Incoming = { kind: "in", file, name, size, received: 0, reported: 0, partial, target, tail: Promise.resolve(), failed: false };
    this.#active.set(id, t);
    if (!size) t.tail = this.#save(id, t).catch((err) => this.#fail(id, t, err));
    return { path: target };
  }

  /** Bytes from the viewer. Writes are queued per file, and acknowledged only once they are on disk. */
  chunk(frame: ArrayBuffer): void {
    const chunk = decodeChunk(frame);
    const t = chunk && this.#active.get(chunk.id);
    if (!chunk || t?.kind !== "in" || t.failed) return;
    const { id, offset, data } = chunk;
    t.tail = t.tail.then(async () => {
      if (t.failed) return;
      if (offset !== t.received || offset + data.length > t.size) throw new UserError("The transfer arrived out of order.");
      await t.file.write(data, 0, data.length, offset);
      t.received += data.length;
      if (t.received - t.reported >= FILE_ACK_EVERY || t.received === t.size) {
        t.reported = t.received;
        this.#link.send({ t: "file.ack", id, offset: t.received });
      }
      // The byte count ends the transfer. A "done" message on another channel could overtake the data.
      if (t.received === t.size) await this.#save(id, t);
    }).catch((err) => this.#fail(id, t, err));
  }

  async #save(id: number, t: Incoming): Promise<void> {
    await t.file.sync();
    await t.file.close();
    await rename(t.partial, t.target);
    this.#active.delete(id);
    this.#link.send({ t: "file.saved", id });
    this.#link.finished(t.name, "received", t.size);
  }

  async #fail(id: number, t: Incoming, err?: unknown): Promise<void> {
    if (t.failed) return;
    t.failed = true;
    this.#active.delete(id);
    await t.file.close().catch(() => {});
    await rm(t.partial, { force: true }).catch(() => {});
    if (err) this.#link.send({ t: "file.error", id, error: describe(err) });
  }

  ack(id: number, offset: number): void {
    const t = this.#active.get(id);
    if (t?.kind !== "out") return;
    t.acked = Math.max(t.acked, offset);
    t.wake();
  }
  pause(id: number, paused: boolean): void {
    const t = this.#active.get(id);
    if (t?.kind !== "out") return;
    t.paused = paused;
    t.wake();
  }
  async cancel(id: number): Promise<void> {
    const t = this.#active.get(id);
    if (t?.kind === "out") {
      t.cancelled = true;
      t.wake();
    } else if (t) await (t.tail = t.tail.then(() => this.#fail(id, t)));
  }
  async cancelAll(): Promise<void> {
    await Promise.all([...this.#active.keys()].map((id) => this.cancel(id)));
  }
}
