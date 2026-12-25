import { execFile } from "node:child_process";
import { connect } from "node:net";
import { join } from "node:path";

const answers = (pipe: string) => new Promise<boolean>((done) => {
  const running = connect(pipe);
  running.once("connect", () => {
    running.destroy();
    done(true);
  });
  running.once("error", () => done(false));
});
const serviceRuns = () => new Promise<boolean>((done) => {
  execFile(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "sc.exe"), ["query", "RemoteMorrowHost"], { windowsHide: true }, (err, out) => done(!err && !out.includes("STOPPED")));
});

/**
 * Asks the app that runs under the Windows service to show its window. False when there is none.
 * The installer opens the app right after starting the service, whose app then needs some seconds itself. So this keeps asking
 * for a while, and for longer as long as the service runs.
 */
export async function askToShow(pipe: string, { runs = serviceRuns, atLeast = 5000, atMost = 60_000 } = {}): Promise<boolean> {
  for (const started = Date.now(); ;) {
    if (await answers(pipe)) return true;
    const waited = Date.now() - started;
    if (waited > atMost || (waited > atLeast && !(await runs()))) return false;
    await new Promise((r) => setTimeout(r, 250));
  }
}
