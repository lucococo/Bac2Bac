const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("servante", {
  load: () => ipcRenderer.invoke("load"),
  save: (payload) => ipcRenderer.invoke("save", payload),
  saveConfig: (cfg) => ipcRenderer.invoke("saveConfig", cfg),
  onCsvChanged: (cb) => ipcRenderer.on("csv-changed", (_e, mtime) => cb(mtime)),
  onReload: (cb) => ipcRenderer.on("reload", () => cb()),
  currentIbom: () => ipcRenderer.invoke("ibom:current"),
  closeIbom: () => ipcRenderer.invoke("ibom:close"),
  onIbom: (cb) => ipcRenderer.on("ibom", (_e, data) => cb(data)),
});
