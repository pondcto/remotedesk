import { spawn, type ChildProcess } from "node:child_process";
import { WindowsInput, type WindowsSink } from "./windows.ts";

/** Sends input through the C# helper, which can follow Windows onto administrator prompts and the sign-in screen. */
export class ServiceInput extends WindowsInput {
  #helper: Helper;
  constructor(exe: string, onDesktop: (name: string) => void) {
    const helper = new Helper(exe, onDesktop);
    super({
      send: (inputs) => helper.write(`i ${inputs.map((i) => ("mi" in i.u ? `m ${i.u.mi.dx} ${i.u.mi.dy} ${i.u.mi.mouseData} ${i.u.mi.dwFlags}` : `k ${i.u.ki.wScan} ${i.u.ki.dwFlags}`)).join(";")}`),
      block: (on) => helper.write(`b ${on ? 1 : 0}`),
    } satisfies WindowsSink);
    this.#helper = helper;
  }
  secureAttention(): void {
    this.#helper.write("s");
  }
  close(): void {
    this.#helper.close();
  }
}

class Helper {
  #exe: string;
  #onDesktop: (name: string) => void;
  #child: ChildProcess | null = null;
  constructor(exe: string, onDesktop: (name: string) => void) {
    this.#exe = exe;
    this.#onDesktop = onDesktop;
    this.#start();
  }
  #start(): void {
    const child = spawn(this.#exe, ["input"], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    this.#child = child;
    let text = "";
    child.stdout!.setEncoding("utf8").on("data", (data: string) => {
      const lines = (text + data).split(/\r?\n/);
      text = lines.pop()!;
      for (const line of lines) {
        if (line.startsWith("desktop ")) this.#onDesktop(line.slice(8));
        else console.error("Input helper:", line);
      }
    });
    child.stdin!.on("error", () => {});
    const again = () => {
      if (this.#child !== child) return;
      this.#child = null;
      setTimeout(() => this.#start(), 1000).unref();
    };
    child.once("error", again);
    child.once("close", again);
  }
  /** Closing its input ends it, and nothing starts it again. */
  close(): void {
    const child = this.#child;
    this.#child = null;
    child?.stdin!.end();
  }
  write(line: string): void {
    this.#child?.stdin!.write(`${line}\n`);
  }
}
