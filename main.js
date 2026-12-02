// Bac2Bac - Electron main process.
// Reads/writes bacs.csv (shared with the KiCad plugin) directly on disk.
const { app, BrowserWindow, ipcMain, dialog, Menu, shell } = require("electron");
const fs = require("fs");
const path = require("path");
const LZString = require("lz-string");

// Folder of the app itself; a relative "csv" path (the default "bacs.csv") is looked up here.
// - dev (npm start): the project folder
// - portable .exe: the folder the .exe sits in (not its temp extraction folder)
// - unpacked build: the folder of Bac2Bac.exe
const EXE_DIR = !app.isPackaged
  ? __dirname
  : process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath);

// Settings (CSV path, recent files, iBOM, drawer layout) live in %APPDATA%\Bac2Bac\settings.json,
// for the built exe and for `npm start` alike: they survive rebuilds and never end up in the git repo.
const CONFIG = path.join(app.getPath("userData"), "settings.json");
// Template for a first run (committed, never written by the app).
const DEFAULT_CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, "bac2bac.default.json"), "utf8"));
const MAX_RECENT = 8;

// The app used to be called "Servante": its data lived in %APPDATA%\Servante.
const OLD_USERDATA = path.join(app.getPath("appData"), "Servante");

let win = null;
let watchedPath = null;

// ---------- config ----------
function loadConfig() {
  if (!fs.existsSync(CONFIG)) {
    // First run: take over the settings of an older version, if any.
    const candidates = [
      path.join(OLD_USERDATA, "servante.json"),  // Servante, settings in AppData
      path.join(EXE_DIR, "servante.json"),       // early Servante builds, settings next to the exe
    ];
    let cfg = DEFAULT_CONFIG;
    for (const old of candidates) {
      if (!fs.existsSync(old)) continue;
      try {
        cfg = JSON.parse(fs.readFileSync(old, "utf8"));
        if (cfg.csv) cfg.csv = path.resolve(EXE_DIR, cfg.csv);
        break;
      } catch { cfg = DEFAULT_CONFIG; }
    }
    fs.mkdirSync(path.dirname(CONFIG), { recursive: true });
    fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 2) + "\n");
  }
  return JSON.parse(fs.readFileSync(CONFIG, "utf8"));
}

// Keep column widths and "picked" checkboxes (browser storage) from the old Servante data folder.
// Must run before the window opens, while the new storage does not exist yet.
function migrateOldStorage() {
  const from = path.join(OLD_USERDATA, "Local Storage");
  const to = path.join(app.getPath("userData"), "Local Storage");
  if (fs.existsSync(from) && !fs.existsSync(to)) {
    try { fs.cpSync(from, to, { recursive: true }); } catch { /* not critical */ }
  }
}
function saveConfig(cfg) {
  fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 2) + "\n");
}
const csvPath = () => path.resolve(EXE_DIR, loadConfig().csv || "bacs.csv");

// Remember a CSV chosen by the user (full path) and put it at the top of the recent list.
function rememberCSV(p) {
  const cfg = loadConfig();
  cfg.csv = p;
  cfg.recent = [p, ...(cfg.recent || []).filter((r) => r.toLowerCase() !== p.toLowerCase())].slice(0, MAX_RECENT);
  saveConfig(cfg);
  buildMenu();
}
const mtimeOf = (p) => fs.statSync(p, { bigint: true }).mtimeNs.toString();

// ---------- CSV ----------
function parseCSV(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

const quote = (v) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

function readCSV(p) {
  let text = fs.readFileSync(p, "utf8");
  const bom = text.charCodeAt(0) === 0xfeff;
  if (bom) text = text.slice(1);
  const rows = parseCSV(text);
  return {
    header: rows[0] || [],
    rows: rows.slice(1),
    bom,
    newline: text.includes("\r\n") ? "\r\n" : "\n",
    mtime: mtimeOf(p),
  };
}

function writeCSV(p, d) {
  const nl = d.newline;
  const body = [d.header, ...d.rows].map((r) => r.map(quote).join(",")).join(nl) + nl;
  fs.copyFileSync(p, p + ".bak");
  const tmp = path.join(path.dirname(p), `.${path.basename(p)}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, (d.bom ? "﻿" : "") + body, "utf8");
  fs.renameSync(tmp, p);
}

// ---------- IPC ----------
ipcMain.handle("load", () => {
  const p = csvPath();
  win?.setTitle(`Bac2Bac — ${p}`);
  if (!fs.existsSync(p)) return { error: `CSV not found: ${p}`, csvPath: p };
  watch(p);
  const d = readCSV(p);
  return { header: d.header, rows: d.rows, mtime: d.mtime, config: loadConfig(), csvPath: p };
});

// The renderer sends the full table (rows in file order, new rows appended).
// Unchanged rows are written back exactly as they were read.
ipcMain.handle("save", (_e, { mtime, rows }) => {
  const p = csvPath();
  const d = readCSV(p);
  if (d.mtime !== mtime) {
    return { error: "bacs.csv was modified by another program since it was loaded.", conflict: true };
  }
  const col = d.header.map((h) => h.trim().toLowerCase()).indexOf("bac");
  if (col < 0) return { error: "No 'bac' column in CSV." };
  if (!Array.isArray(rows)) return { error: "Invalid data." };
  for (const r of rows) {
    if (!Array.isArray(r) || r.length !== d.header.length || r.some((c) => typeof c !== "string" || /[\r\n]/.test(c))) {
      return { error: `Invalid row: ${JSON.stringify(r)}` };
    }
    if (!r[col].trim()) return { error: `Row without bac: ${r.join(",")}` };
  }
  d.rows = rows;
  try {
    writeCSV(p, d);
  } catch (err) {
    return { error: `Could not write ${p}: ${err.message}` };
  }
  return { ok: true, mtime: mtimeOf(p) };
});

// Drawer layout (settings.json) - saved immediately, keeps the csv path.
ipcMain.handle("saveConfig", (_e, cfg) => {
  try {
    const current = loadConfig();
    saveConfig({ ...current, outsideLabel: cfg.outsideLabel || current.outsideLabel, drawers: cfg.drawers });
    return { ok: true, config: loadConfig() };
  } catch (err) {
    return { error: `Could not write ${CONFIG}: ${err.message}` };
  }
});

// ---------- iBOM (InteractiveHtmlBom .html) ----------
// The page embeds `var config = {...}` and `var pcbdata = JSON.parse(LZString.decompressFromBase64("..."))`
// (or plain JSON for uncompressed iboms).
function readIbom(p) {
  const html = fs.readFileSync(p, "utf8");
  const cfgLine = /^\s*var config = (.*)$/m.exec(html);
  const config = cfgLine ? JSON.parse(cfgLine[1].trim().replace(/;$/, "")) : {};
  let pcb;
  const lz = /var pcbdata = JSON\.parse\(LZString\.decompressFromBase64\("([^"]+)"\)\)/.exec(html);
  if (lz) pcb = JSON.parse(LZString.decompressFromBase64(lz[1]));
  else {
    const raw = /^\s*var pcbdata = (.*)$/m.exec(html);
    if (!raw) throw new Error("This file does not look like an InteractiveHtmlBom page (no pcbdata).");
    pcb = JSON.parse(raw[1].trim().replace(/;$/, ""));
  }
  if (!pcb.footprints || !pcb.bom || !pcb.bom.both || !pcb.bom.fields) {
    throw new Error(`Unsupported iBOM format (version ${pcb.ibom_version || "unknown"}). Regenerate it with InteractiveHtmlBom 2.4 or newer.`);
  }
  // Not drawn by Bac2Bac: keep the IPC payload small.
  delete pcb.tracks;
  delete pcb.zones;
  delete pcb.font_data;
  if (pcb.drawings) delete pcb.drawings.fabrication;
  return { path: p, name: path.basename(p), config, pcb };
}

let watchedIbom = null;
function watchIbom(p) {
  if (watchedIbom === p) return;
  if (watchedIbom) fs.unwatchFile(watchedIbom);
  watchedIbom = p;
  if (!p) return;
  fs.watchFile(p, { interval: 1500 }, (cur) => {
    if (!cur.mtimeMs || watchedIbom !== p) return;
    try { win?.webContents.send("ibom", readIbom(p)); } catch { /* half-written file: next change will retry */ }
  });
}

function ibomResult(p) {
  if (!p) { watchIbom(null); return null; }
  if (!fs.existsSync(p)) return { error: `iBOM not found: ${p}` };
  try {
    const d = readIbom(p);
    watchIbom(p);
    return d;
  } catch (err) {
    return { error: `Could not read ${path.basename(p)}: ${err.message}` };
  }
}

ipcMain.handle("ibom:current", () => ibomResult(loadConfig().ibom || null));
ipcMain.handle("ibom:close", () => setIbom(null));

function setIbom(p) {
  const cfg = loadConfig();
  cfg.ibom = p;
  if (p) cfg.recentIbom = [p, ...(cfg.recentIbom || []).filter((r) => r.toLowerCase() !== p.toLowerCase())].slice(0, MAX_RECENT);
  saveConfig(cfg);
  buildMenu();
  const res = ibomResult(p);
  if (res?.error) {
    cfg.ibom = null;
    saveConfig(cfg);
    buildMenu();
  }
  win?.webContents.send("ibom", res);
  return res;
}

async function chooseIbom() {
  const cur = loadConfig().ibom;
  const r = await dialog.showOpenDialog(win, {
    title: "Open InteractiveHtmlBom",
    defaultPath: cur ? path.dirname(cur) : undefined,
    filters: [{ name: "iBOM (html)", extensions: ["html", "htm"] }, { name: "All files", extensions: ["*"] }],
    properties: ["openFile"],
  });
  if (!r.canceled && r.filePaths[0]) setIbom(r.filePaths[0]);
}

// ---------- file watching (KiCad plugin or anyone else editing the CSV) ----------
function watch(p) {
  if (watchedPath === p) return;
  if (watchedPath) fs.unwatchFile(watchedPath);
  watchedPath = p;
  fs.watchFile(p, { interval: 1000 }, () => {
    if (win && fs.existsSync(p)) win.webContents.send("csv-changed", mtimeOf(p));
  });
}

// Ask before throwing away unsaved changes (must happen BEFORE switching file,
// otherwise a later Save would write the old table into the newly chosen CSV).
async function confirmDiscard() {
  const pending = await win.webContents.executeJavaScript("pendingChanges().length").catch(() => 0);
  if (!pending) return true;
  const choice = dialog.showMessageBoxSync(win, {
    type: "question",
    buttons: ["Discard changes", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    title: "Unsaved changes",
    message: `You have ${pending} unsaved change(s). Discard them?`,
  });
  return choice === 0;
}

async function openCSV(p) {
  if (!(await confirmDiscard())) return;
  if (!fs.existsSync(p)) {
    dialog.showMessageBoxSync(win, { type: "error", title: "File not found", message: `File not found:\n${p}` });
    const cfg = loadConfig();
    cfg.recent = (cfg.recent || []).filter((r) => r !== p);
    saveConfig(cfg);
    return buildMenu();
  }
  rememberCSV(p);
  win.webContents.send("reload");
}

async function chooseCSV() {
  const r = await dialog.showOpenDialog(win, {
    title: "Open bacs.csv",
    defaultPath: csvPath(),
    filters: [{ name: "CSV", extensions: ["csv"] }, { name: "All files", extensions: ["*"] }],
    properties: ["openFile"],
  });
  if (r.canceled || !r.filePaths[0]) return;
  await openCSV(r.filePaths[0]);
}

async function reloadFromDisk() {
  if (await confirmDiscard()) win.webContents.send("reload");
}

// ---------- window ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1500,
    height: 950,
    minWidth: 1000,
    minHeight: 650,
    title: "Bac2Bac",
    icon: path.join(__dirname, "build", "icon.png"),
    backgroundColor: "#eef0f3",
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true },
  });
  win.loadFile(path.join(__dirname, "renderer", "index.html"));

  // External links (Farnell) open in the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e) => e.preventDefault());

  // Unsaved moves: the page blocks unload, we ask the user.
  win.webContents.on("will-prevent-unload", (e) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: "question",
      buttons: ["Discard changes", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      title: "Unsaved changes",
      message: "You have unsaved changes. Discard them?",
    });
    if (choice === 0) e.preventDefault();
  });

  buildMenu();
}

function buildMenu() {
  const cfg = loadConfig();
  const current = csvPath().toLowerCase();
  const recent = (cfg.recent || []).map((p) => ({
    label: p,
    type: "checkbox",
    checked: p.toLowerCase() === current,
    click: () => openCSV(p),
  }));
  const recentIbom = (cfg.recentIbom || []).map((p) => ({
    label: p,
    type: "checkbox",
    checked: !!cfg.ibom && p.toLowerCase() === cfg.ibom.toLowerCase(),
    click: () => setIbom(p),
  }));
  const menu = Menu.buildFromTemplate([
    {
      label: "File",
      submenu: [
        { label: "Open CSV…", accelerator: "CmdOrCtrl+O", click: chooseCSV },
        {
          label: "Open Recent",
          submenu: recent.length
            ? [...recent, { type: "separator" }, { label: "Clear list", click: () => { const c = loadConfig(); c.recent = []; saveConfig(c); buildMenu(); } }]
            : [{ label: "(none)", enabled: false }],
        },
        { label: "Reload from disk", accelerator: "F5", click: reloadFromDisk },
        { type: "separator" },
        { label: "Open iBOM…", accelerator: "CmdOrCtrl+I", click: chooseIbom },
        {
          label: "Open Recent iBOM",
          submenu: recentIbom.length
            ? [...recentIbom, { type: "separator" }, { label: "Clear list", click: () => { const c = loadConfig(); c.recentIbom = []; saveConfig(c); buildMenu(); } }]
            : [{ label: "(none)", enabled: false }],
        },
        { label: "Close iBOM", enabled: !!cfg.ibom, click: () => setIbom(null) },
        { type: "separator" },
        { label: "Show CSV in folder", click: () => shell.showItemInFolder(csvPath()) },
        { label: "Edit settings (settings.json)", click: () => shell.openPath(CONFIG) },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    { label: "View", submenu: [{ role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }, { role: "toggleDevTools" }] },
  ]);
  Menu.setApplicationMenu(menu);
}

migrateOldStorage();
app.whenReady().then(createWindow);
app.on("window-all-closed", () => app.quit());
