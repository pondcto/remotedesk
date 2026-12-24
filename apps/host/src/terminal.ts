import { homedir } from "node:os";
import { spawn, type IPty } from "node-pty";
import type { TerminalMessage, TerminalOutput } from "@remotemorrow/protocol";

/** The viewer's shell, running as the signed-in user of this computer. */
export class Terminal {
  #pty: IPty | null = null;
  readonly shell = process.platform === "win32" ? "powershell.exe" : (process.env.SHELL ?? "/bin/bash");
  #send: (message: TerminalOutput) => void;

  constructor(send: (message: TerminalOutput) => void) {
    this.#send = send;
  }

  open(cols: number, rows: number): void {
    this.close();
    const env = Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== undefined && !/^(ELECTRON_|NODE_OPTIONS|RM_)/.test(k))) as Record<string, string>;
    const pty = spawn(this.shell, process.platform === "win32" ? ["-NoLogo"] : ["-l"], { name: "xterm-256color", cols, rows, cwd: homedir(), env });
    this.#pty = pty;
    pty.onData((data) => {
      if (this.#pty === pty) this.#send({ t: "data", data });
    });
    pty.onExit(({ exitCode }) => {
      if (this.#pty !== pty) return;
      this.close(); // node-pty keeps a worker alive after the shell exits by itself, until it's told to stop.
      this.#send({ t: "exit", code: exitCode });
    });
  }
  handle(message: TerminalMessage): void {
    if (message.t === "data") this.#pty?.write(message.data);
    else this.#pty?.resize(message.cols, message.rows);
  }
  close(): void {
    const pty = this.#pty;
    this.#pty = null;
    try {
      pty?.kill();
    } catch {
      // Already gone.
    }
  }
}
