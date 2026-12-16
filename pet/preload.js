const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("pet", {
  busy: v => ipcRenderer.send("pet-busy", !!v),
  size: mode => ipcRenderer.send("pet-size", String(mode)),
  stay: v => ipcRenderer.send("pet-stay", !!v),
  open: url => ipcRenderer.send("pet-open", String(url)),
  quit: () => ipcRenderer.send("pet-quit"),
  dragStart: () => ipcRenderer.send("pet-drag-start"),
  drag: (dx, dy) => ipcRenderer.send("pet-drag", Number(dx) || 0, Number(dy) || 0),
  dragEnd: () => ipcRenderer.send("pet-drag-end"),
  onBack: cb => ipcRenderer.on("pet-back", (e, minutes) => cb(minutes)),
  onWalk: cb => ipcRenderer.on("pet-walk", (e, walking) => cb(walking))
});
