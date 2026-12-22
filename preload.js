const { contextBridge, ipcRenderer } = require("electron");

// Main window
contextBridge.exposeInMainWorld("bac2bac", {
  load: () => ipcRenderer.invoke("load"),
  save: (payload) => ipcRenderer.invoke("save", payload),
  saveConfig: (cfg) => ipcRenderer.invoke("saveConfig", cfg),
  exportLabels: (payload) => ipcRenderer.invoke("labels:export", payload),
  onCsvChanged: (cb) => ipcRenderer.on("csv-changed", (_e, mtime) => cb(mtime)),
  onCabinetChanged: (cb) => ipcRenderer.on("cabinet-changed", (_e, d) => cb(d)),
  onReload: (cb) => ipcRenderer.on("reload", () => cb()),
  currentIbom: () => ipcRenderer.invoke("ibom:current"),
  closeIbom: () => ipcRenderer.invoke("ibom:close"),
  onIbom: (cb) => ipcRenderer.on("ibom", (_e, data) => cb(data)),
  // detachable panels
  openPanel: (kind) => ipcRenderer.invoke("panel:open", kind),
  closePanel: (kind) => ipcRenderer.invoke("panel:close", kind),
  openPanels: () => ipcRenderer.invoke("panel:list"),
  pushPanel: (kind, state) => ipcRenderer.send("panel:push", kind, state),
  onPanel: (cb) => ipcRenderer.on("panel:event", (_e, kind, ev) => cb(kind, ev)),
});

// Panel windows (PCB, BOM, journal)
contextBridge.exposeInMainWorld("panel", {
  ready: () => ipcRenderer.send("panel:ready"),
  act: (action) => ipcRenderer.send("panel:action", action),
  closeSelf: () => ipcRenderer.send("panel:closeSelf"),
  onState: (cb) => ipcRenderer.on("panel:state", (_e, state) => cb(state)),
  readJournal: () => ipcRenderer.invoke("journal:read"),
  openJournalFile: () => ipcRenderer.invoke("journal:open"),
  onJournalUpdated: (cb) => ipcRenderer.on("journal-updated", () => cb()),
});
