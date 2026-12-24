import { contextBridge, ipcRenderer } from "electron";
import type { FromEngine, ToEngine } from "./engine/messages.ts";

contextBridge.exposeInMainWorld("bridge", {
  send: (message: FromEngine) => ipcRenderer.send("engine", message),
  onMessage: (handler: (message: ToEngine) => void) => ipcRenderer.on("engine", (_event, message) => handler(message)),
  testPattern: process.argv.includes("--rm-test-pattern"),
});
