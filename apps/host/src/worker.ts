import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe } from "./files.ts";
import { FILE_FRAME, frame, FrameReader, jsonFrame } from "./frames.ts";
import { LocalTools } from "./tools.ts";

/**
 * Runs as the person signed in to Windows, started by the host app when it runs as a service itself.
 * Lives as long as one viewer's session, and ends when its input closes.
 */
const send = (message: object) => process.stdout.write(jsonFrame(message));

/** Electron's recycle bin call isn't available here. The path travels as a variable, never as part of the script. */
const trash = async (path: string): Promise<void> => {
  const script = "Add-Type -AssemblyName Microsoft.VisualBasic; $p=$env:RM_PATH; $f=[Microsoft.VisualBasic.FileIO.FileSystem]; if (Test-Path -LiteralPath $p -PathType Container) { $f::DeleteDirectory($p,'OnlyErrorDialogs','SendToRecycleBin') } else { $f::DeleteFile($p,'OnlyErrorDialogs','SendToRecycleBin') }";
  await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { env: { ...process.env, RM_PATH: path }, timeout: 60_000, windowsHide: true });
};

const tools = new LocalTools({
  send: (m) => send({ k: "send", m }),
  frame: (data) => void process.stdout.write(frame(FILE_FRAME, new Uint8Array(data))),
  finished: (name, direction, bytes) => send({ k: "finished", name, direction, bytes }),
  terminal: (m) => send({ k: "terminal", m }),
}, trash);

const reader = new FrameReader((kind, payload) => {
  if (kind === FILE_FRAME) return tools.chunk(payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.length) as ArrayBuffer);
  const m = JSON.parse(payload.toString("utf8"));
  if (m.k === "terminal") tools.terminal(m.m);
  else if (m.k === "transfer") tools.transfer(m.m);
  else tools.call(m.method, m.params).then((result) => send({ k: "result", id: m.id, result: result ?? null }), (err) => send({ k: "error", id: m.id, error: describe(err) }));
});
process.stdin.on("data", (data: Buffer) => reader.push(data));
process.stdin.on("end", () => void tools.close().finally(() => process.exit(0)));
