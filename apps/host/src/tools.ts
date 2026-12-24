import { spawn } from "node:child_process";
import type { ControllerMessage, RpcMethod, RpcParams, TerminalMessage, TerminalOutput } from "@remotemorrow/protocol";
import { list, makeDir, places, renameEntry, Transfers, trashable, type TransferLink } from "./files.ts";
import { endProcess, events, processes, restartProcess, runElevated, specs, systemAction } from "./system.ts";
import { Terminal } from "./terminal.ts";

/** Everything that touches the signed-in person's files and programs, and so must run with their rights only. */
export type ToolMethod = Extract<RpcMethod, `fs.${string}` | `file.${string}` | `process.${string}` | `terminal.${string}` | "specs.get" | "events.list" | "system.action"> | "url.open";
export type TransferControl = Extract<ControllerMessage, { t: "file.ack" | "file.pause" | "file.resume" | "file.cancel" }>;
export interface ToolsLink extends TransferLink { terminal(message: TerminalOutput): void }

export interface Tools {
  /** Parameters are already validated and permitted. Resolves with the call's result, or the affected program's name. */
  call(method: ToolMethod, params: unknown): Promise<unknown>;
  chunk(frame: ArrayBuffer): void;
  terminal(message: TerminalMessage): void;
  transfer(message: TransferControl): void;
  close(): Promise<void>;
}

/** Does the work in this process. */
export class LocalTools implements Tools {
  #terminal: Terminal;
  #transfers: Transfers;
  #trash: (path: string) => Promise<void>;

  constructor(link: ToolsLink, trash: (path: string) => Promise<void>) {
    this.#terminal = new Terminal((m) => link.terminal(m));
    this.#transfers = new Transfers(link);
    this.#trash = trash;
  }

  async call(method: ToolMethod, params: unknown): Promise<unknown> {
    const p = <M extends RpcMethod>(_: M) => params as RpcParams<M> & object;
    switch (method) {
      case "process.list": return processes();
      case "process.end": return endProcess(p("process.end").pid);
      case "process.restart": return restartProcess(p("process.restart").pid);
      case "specs.get": return specs();
      case "events.list": return events(p("events.list").log);
      case "system.action": return systemAction(p("system.action").action);
      case "terminal.open": {
        const { cols, rows } = p("terminal.open");
        this.#terminal.open(cols, rows);
        return { shell: this.#terminal.shell };
      }
      case "terminal.elevated": return { output: await runElevated(p("terminal.elevated").command) };
      case "fs.places": return places();
      case "fs.list": return list(p("fs.list").path);
      case "fs.mkdir": return makeDir(p("fs.mkdir").path);
      case "fs.rename": return renameEntry(p("fs.rename").path, p("fs.rename").name);
      case "fs.delete": {
        const target = await trashable(p("fs.delete").path);
        await this.#trash(target);
        return target;
      }
      case "file.download": return this.#transfers.download(p("file.download").id, p("file.download").path);
      case "file.upload": {
        const { id, dir, name, size, overwrite } = p("file.upload");
        return this.#transfers.upload(id, dir, name, size, overwrite);
      }
      case "url.open":
        spawn("rundll32.exe", ["url.dll,FileProtocolHandler", (params as { url: string }).url], { detached: true, stdio: "ignore" }).unref();
        return null;
    }
  }
  chunk(frame: ArrayBuffer): void {
    this.#transfers.chunk(frame);
  }
  terminal(message: TerminalMessage): void {
    this.#terminal.handle(message);
  }
  transfer(m: TransferControl): void {
    if (m.t === "file.ack") this.#transfers.ack(m.id, m.offset);
    else if (m.t === "file.cancel") void this.#transfers.cancel(m.id);
    else this.#transfers.pause(m.id, m.t === "file.pause");
  }
  async close(): Promise<void> {
    this.#terminal.close();
    await this.#transfers.cancelAll();
  }
}
