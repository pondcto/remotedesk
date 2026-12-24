import { contextBridge, ipcRenderer } from "electron";
import type { UiAction, UiState } from "./ui/state.ts";

contextBridge.exposeInMainWorld("host", {
  act: (action: UiAction) => ipcRenderer.invoke("ui:act", action),
  onState: (handler: (state: UiState) => void) => {
    ipcRenderer.on("ui:state", (_event, state) => handler(state));
    void ipcRenderer.invoke("ui:state").then(handler);
  },
});
