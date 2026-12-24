import { spawn, type ChildProcess } from "node:child_process";
import { decodeChunk, type HostMessage, type TerminalMessage } from "@remotemorrow/protocol";
import { UserError } from "./files.ts";
import { FILE_FRAME, frame, FrameReader, jsonFrame } from "./frames.ts";
import type { ToolMethod, Tools, ToolsLink, TransferControl } from "./tools.ts";

const NOBODY_SIGNED_IN = 3;

/**
 * Hands the work to a process running as the signed-in person. It starts on first use, and again after
 * someone else signs in. What it says is not trusted with anything beyond this one viewer's own files and terminal.
 */
export class WorkerTools implements Tools {
  #link: ToolsLink;
  #command: string[];
  #child: ChildProcess | null = null;
  #calls = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  #nextId = 1;
  /** Copies under way, which nobody else would report as failed if the process disappeared. */
  #copies = new Set<number>();
  #shell = false;

  constructor(link: ToolsLink, command: string[]) {
    this.#link = link;
    this.#command = command;
  }

  #start(): ChildProcess {
    if (this.#child) return this.#child;
    const child = spawn(this.#command[0]!, this.#command.slice(1), { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.#child = child;
    const reader = new FrameReader((kind, payload) => this.#receive(kind, payload));
    child.stdout!.on("data", (data: Buffer) => {
      try {
        reader.push(data);
      } catch (err) {
        console.error("The user process sent something invalid:", err);
        child.kill();
      }
    });
    let said = "";
    child.stderr!.on("data", (data) => (said = (said + data).slice(-2000)));
    child.stdin!.on("error", () => {}); // Reported through its exit.
    child.once("error", (err) => this.#gone(child, err.message));
    child.once("close", (code) => {
      if (code && code !== NOBODY_SIGNED_IN) console.error(`The user process ended with code ${code}: ${said}`);
      this.#gone(child, code === NOBODY_SIGNED_IN
        ? "Nobody is signed in to Windows on that computer. Sign in on its screen first, then try again." : "The person there signed out, or the program doing this work stopped. Try again.");
    });
    return child;
  }

  #gone(child: ChildProcess, reason: string): void {
    if (this.#child !== child) return;
    this.#child = null;
    for (const { reject } of this.#calls.values()) reject(new UserError(reason));
    this.#calls.clear();
    for (const id of this.#copies) this.#link.send({ t: "file.error", id, error: reason });
    this.#copies.clear();
    if (this.#shell) this.#link.terminal({ t: "exit", code: 1 });
    this.#shell = false;
  }

  #receive(kind: number, payload: Buffer): void {
    if (kind === FILE_FRAME) {
      const data = payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.length) as ArrayBuffer;
      if (decodeChunk(data)) this.#link.frame(data);
      return;
    }
    const m = JSON.parse(payload.toString("utf8"));
    if (m.k === "result" || m.k === "error") {
      const call = this.#calls.get(m.id);
      this.#calls.delete(m.id);
      if (m.k === "result") call?.resolve(m.result);
      else call?.reject(new UserError(String(m.error)));
    } else if (m.k === "terminal") this.#link.terminal(m.m);
    else if (m.k === "finished") this.#link.finished(String(m.name), m.direction, Number(m.bytes));
    else if (m.k === "send" && ["file.ack", "file.done", "file.saved", "file.error"].includes(m.m?.t)) {
      const message = m.m as Extract<HostMessage, { t: `file.${string}` }>;
      if (message.t !== "file.ack") this.#copies.delete(message.id);
      this.#link.send(message);
    }
  }

  call(method: ToolMethod, params: unknown): Promise<unknown> {
    const child = this.#start();
    const id = this.#nextId++;
    if (method === "terminal.open") this.#shell = true;
    return new Promise((resolve, reject) => {
      const copy = method === "file.download" || method === "file.upload" ? (params as { id: number }).id : null;
      if (copy !== null) this.#copies.add(copy);
      this.#calls.set(id, {
        resolve, reject: (err) => {
          if (copy !== null) this.#copies.delete(copy);
          reject(err);
        },
      });
      child.stdin!.write(jsonFrame({ k: "call", id, method, params }));
    });
  }
  #tell(data: Buffer): void {
    this.#child?.stdin!.write(data);
  }
  chunk(data: ArrayBuffer): void {
    this.#tell(frame(FILE_FRAME, new Uint8Array(data)));
  }
  terminal(m: TerminalMessage): void {
    this.#tell(jsonFrame({ k: "terminal", m }));
  }
  transfer(m: TransferControl): void {
    if (m.t === "file.cancel") this.#copies.delete(m.id);
    this.#tell(jsonFrame({ k: "transfer", m }));
  }
  async close(): Promise<void> {
    const child = this.#child;
    this.#child = null;
    if (!child) return;
    // Closing its input lets it clean up half-written files first.
    child.stdin!.end();
    const timer = setTimeout(() => child.kill(), 5000);
    child.once("close", () => clearTimeout(timer));
  }
}
