// Bac2Bac - Electron main process.
// Reads/writes bacs.csv (shared with the KiCad plugin) directly on disk.
const { app, BrowserWindow, ipcMain, dialog, Menu, shell, screen } = require("electron");
const fs = require("fs");
const path = require("path");
const LZString = require("lz-string");
const { parseStock, formatStock, quote } = require("./csv");
const { cabinetPath, readCabinet, writeCabinet } = require("./cabinet");

// Folder of the app itself; a relative "csv" path (the default "bacs.csv") is looked up here.
// - dev (npm start): the project folder
// - portable .exe: the folder the .exe sits in (not its temp extraction folder)
// - unpacked build: the folder of Bac2Bac.exe
const EXE_DIR = !app.isPackaged
  ? __dirname
  : process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath);

// Settings (CSV path, recent files, iBOM) live in %APPDATA%\Bac2Bac\settings.json,
// for the built exe and for `npm start` alike: they survive rebuilds and never end up in the git repo.
const CONFIG = path.join(app.getPath("userData"), "settings.json");
// Template for a first run (committed, never written by the app).
const DEFAULT_CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, "bac2bac.default.json"), "utf8"));
const MAX_RECENT = 8;

// The app used to be called "Servante": its data lived in %APPDATA%\Servante.
const OLD_USERDATA = path.join(app.getPath("appData"), "Servante");

let win = null;
let watchedPath = null;
let quitting = false; // panels closed while quitting stay "open" in settings, to come back next time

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
const readCSV = (p) => ({ ...parseStock(fs.readFileSync(p)), mtime: mtimeOf(p) });

function writeCSV(p, data) {
  fs.copyFileSync(p, p + ".bak");
  const tmp = path.join(path.dirname(p), `.${path.basename(p)}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, p);
}

// ---------- cabinet setup (<csv name>.cabinet.json, next to the CSV) ----------
// A CSV without one gets the last layout used, from settings.json (where it was kept before 1.3).
// What is outside the drawers is called CARTE in a CSV with French columns, BOARD in English (unless renamed).
let french = false; // columns of the CSV in use
function loadCabinet(csv) {
  const cfg = loadConfig();
  if (["CARTE", "BOARD", undefined].includes(cfg.outsideLabel)) cfg.outsideLabel = french ? "CARTE" : "BOARD";
  let cabinet;
  try {
    cabinet = readCabinet(csv);
    if (cabinet) return { config: { ...cfg, ...cabinet } };
  } catch (err) {
    return { config: { outsideTypes: ["J"], ...cfg }, cabinetError: `${err.message}. The last layout used is shown instead.` };
  }
  try {
    writeCabinet(csv, cfg);
    return { config: { ...cfg, ...readCabinet(csv) } };
  } catch { // read-only folder: the layout still works from settings.json
    return { config: { outsideTypes: ["J"], ...cfg } };
  }
}

// ---------- IPC ----------
ipcMain.handle("load", () => {
  const p = csvPath();
  win?.setTitle(`Bac2Bac — ${p}`);
  if (!fs.existsSync(p)) return { error: `CSV not found: ${p}`, csvPath: p };
  watch(p);
  let d;
  try {
    d = readCSV(p);
  } catch (err) {
    return { error: `Could not read ${p}: ${err.message}`, csvPath: p };
  }
  french = d.french;
  return { header: d.header, columns: d.columns, rows: d.rows, mtime: d.mtime, ...loadCabinet(p), csvPath: p };
});

// The renderer sends every part (rows in file order, new rows appended), with the index of the part each one was
// loaded from (null for a new part). Unchanged parts, comments, separator and encoding are written back as they were read.
ipcMain.handle("save", (_e, { mtime, rows, src, journal }) => {
  const p = csvPath();
  let d;
  try {
    d = readCSV(p);
  } catch (err) {
    return { error: `Could not read ${p}: ${err.message}` };
  }
  if (d.mtime !== mtime) {
    return { error: "bacs.csv was modified by another program since it was loaded.", conflict: true };
  }
  const validSrc = (i) => i === null || (Number.isInteger(i) && i >= 0 && i < d.rows.length);
  if (!Array.isArray(rows) || !Array.isArray(src) || src.length !== rows.length || !src.every(validSrc)) return { error: "Invalid data." };
  for (const r of rows) {
    if (!Array.isArray(r) || r.length < d.header.length || r.some((c) => typeof c !== "string")) {
      return { error: `Invalid row: ${JSON.stringify(r)}` };
    }
    if (!r[d.bin].trim()) return { error: `Row without a bin: ${r.join(",")}` };
  }
  try {
    writeCSV(p, formatStock(d, rows, src));
  } catch (err) {
    return { error: `Could not write ${p}: ${err.message}` };
  }
  const res = { ok: true, mtime: mtimeOf(p) };
  const n = journal?.items?.length || 0;
  const err = appendJournal(`Saved ${path.basename(p)} (${n} change${n > 1 ? "s" : ""})`, journal);
  if (err) res.journalError = err;
  return res;
});

// Labels of a drawer as CSV (first row = column names). UTF-8 with BOM so that accents, µ and Ω survive the import.
ipcMain.handle("labels:export", async (_e, { drawer, rows }) => {
  if (!Array.isArray(rows) || !rows.every((r) => Array.isArray(r) && r.every((c) => typeof c === "string"))) return { error: "Invalid data." };
  const r = await dialog.showSaveDialog(win, {
    title: `Export the labels of drawer ${drawer}`,
    defaultPath: path.join(path.dirname(csvPath()), `labels_${drawer}.csv`),
    filters: [{ name: "CSV", extensions: ["csv"] }],
  });
  if (r.canceled || !r.filePath) return { canceled: true };
  if (path.resolve(r.filePath).toLowerCase() === csvPath().toLowerCase()) {
    return { error: "Labels not exported: this is the stock file itself. Choose another name." };
  }
  try {
    fs.writeFileSync(r.filePath, "\ufeff" + rows.map((x) => x.map((c) => quote(c)).join(",")).join("\r\n") + "\r\n", "utf8");
  } catch (err) {
    return { error: `Could not write ${r.filePath}: ${err.message}` };
  }
  return { path: r.filePath };
});

// ---------- journal (<csv name>.journal.md, next to the CSV) ----------
// Human-readable Markdown, one entry per save; the Journal window parses it back:
//   ## 2026-12-04 14:32:05 — Saved bacs.csv (2 changes)
//   > optional note
//   - [move] R 10k 0805: A12 → A14
const JOURNAL_KINDS = ["move", "swap", "add", "edit", "delete", "drawer"];
function journalPath(csv = csvPath()) {
  return path.join(path.dirname(csv), `${path.basename(csv).replace(/\.csv$/i, "")}.journal.md`);
}
const stamp = (d = new Date()) => {
  const z = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())}`;
};
const oneLine = (t) => String(t).replace(/[\r\n]+/g, " ").trim();

// Returns an error message, or null.
function appendJournal(title, journal) {
  const items = (Array.isArray(journal?.items) ? journal.items : [])
    .filter((it) => it && JOURNAL_KINDS.includes(it.kind) && typeof it.text === "string");
  if (!items.length) return null;
  const jp = journalPath();
  try {
    let out = "";
    if (!fs.existsSync(jp)) {
      out += `# Bac2Bac journal — ${path.basename(csvPath())}\n\n` +
        "Every change saved by Bac2Bac is added at the end of this file (Window › Journal of changes shows it).\n" +
        "Line format: `- [kind] description`, kind = move, swap, add, edit, delete or drawer.\n";
    }
    out += `\n## ${stamp()} — ${oneLine(title)}\n`;
    const note = typeof journal.note === "string" ? journal.note.trim() : "";
    if (note) out += note.split(/\r?\n/).map((l) => `> ${l}`.trimEnd()).join("\n") + "\n";
    out += "\n" + items.map((it) => `- [${it.kind}] ${oneLine(it.text)}`).join("\n") + "\n";
    fs.appendFileSync(jp, out, "utf8");
  } catch (err) {
    return `Saved, but the journal ${jp} could not be written: ${err.message}`;
  }
  panels.journal?.webContents.send("journal-updated");
  return null;
}

ipcMain.handle("journal:read", () => {
  const jp = journalPath();
  try {
    return { path: jp, text: fs.existsSync(jp) ? fs.readFileSync(jp, "utf8") : "" };
  } catch (err) {
    return { path: jp, text: "", error: err.message };
  }
});
// Opens the journal in the default editor (or shows the CSV folder while there is no journal yet).
function openJournalFile() {
  const jp = journalPath();
  if (fs.existsSync(jp)) shell.openPath(jp);
  else shell.showItemInFolder(csvPath());
}
ipcMain.handle("journal:open", openJournalFile);

// Drawer layout - saved immediately, next to the CSV, and in settings.json as the start for a CSV that has none.
ipcMain.handle("saveConfig", (_e, cfg) => {
  const p = csvPath();
  try {
    const current = loadConfig();
    const cabinet = { ...(readCabinet(p) || current), drawers: cfg.drawers };
    writeCabinet(p, cabinet);
    saveConfig({ ...current, outsideLabel: cabinet.outsideLabel, outsideTypes: cabinet.outsideTypes, drawers: cabinet.drawers });
  } catch (err) {
    return { error: `Drawers not saved: ${err.message}` };
  }
  const journalError = appendJournal(`Drawers changed (${path.basename(cabinetPath(p))})`, cfg.journal);
  return { ok: true, config: loadCabinet(p).config, journalError };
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
  if (watchedPath) for (const f of [watchedPath, cabinetPath(watchedPath), journalPath(watchedPath)]) fs.unwatchFile(f);
  watchedPath = p;
  fs.watchFile(cabinetPath(p), { interval: 1000 }, (cur) => {
    if (cur.mtimeMs) win?.webContents.send("cabinet-changed", loadCabinet(p));
  });
  // add_parts.py of the KiCad plugin writes in the journal too.
  fs.watchFile(journalPath(p), { interval: 1000 }, () => panels.journal?.webContents.send("journal-updated"));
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

// ---------- detachable panels (separate windows) ----------
// The main window keeps all the state; a panel window only draws what the main window pushes to it
// and sends user actions back. Closing a panel window puts the panel back in the main window.
const PANELS = {
  pcb: { title: "PCB", page: "panel.html", width: 1000, height: 760 },
  bom: { title: "BOM", page: "panel.html", width: 520, height: 860 },
  journal: { title: "Journal of changes", page: "journal.html", width: 820, height: 860 },
};
const panels = {}; // kind -> BrowserWindow

function panelConfig(kind, patch) {
  const cfg = loadConfig();
  cfg.windows = cfg.windows || {};
  cfg.windows[kind] = { ...(cfg.windows[kind] || {}), ...patch };
  saveConfig(cfg);
}
// Saved bounds are only reused if they are still (mostly) on a connected screen.
function visibleBounds(b) {
  if (!b || !(b.width > 200 && b.height > 150)) return null;
  const ok = screen.getAllDisplays().some(({ workArea: a }) =>
    b.x < a.x + a.width - 80 && b.x + b.width > a.x + 80 && b.y >= a.y - 20 && b.y < a.y + a.height - 80);
  return ok ? b : null;
}
const kindOf = (wc) => Object.keys(panels).find((k) => panels[k].webContents === wc);
const toMain = (kind, ev) => win?.webContents.send("panel:event", kind, ev);

function openPanel(kind, { background = false } = {}) {
  const P = PANELS[kind];
  if (!P) return;
  if (panels[kind]) {
    if (panels[kind].isMinimized()) panels[kind].restore();
    return panels[kind].focus();
  }
  const saved = loadConfig().windows?.[kind] || {};
  const b = visibleBounds(saved.bounds);
  const w = new BrowserWindow({
    width: P.width, height: P.height, ...(b || {}),
    minWidth: 360, minHeight: 300, show: false,
    title: `Bac2Bac — ${P.title}`,
    icon: path.join(__dirname, "build", "icon.png"),
    backgroundColor: "#eef0f3",
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true },
  });
  w.removeMenu();
  w.loadFile(path.join(__dirname, "renderer", P.page), { query: { kind } });
  w.once("ready-to-show", () => {
    if (saved.maximized) w.maximize();
    background ? w.showInactive() : w.show();
  });
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  w.webContents.on("will-navigate", (e) => e.preventDefault());
  w.on("close", () => panelConfig(kind, { bounds: w.getNormalBounds(), maximized: w.isMaximized() }));
  w.on("closed", () => {
    delete panels[kind];
    if (!quitting) panelConfig(kind, { open: false });
    toMain(kind, { type: "closed" });
    buildMenu();
  });
  panels[kind] = w;
  panelConfig(kind, { open: true });
  toMain(kind, { type: "opened" });
  buildMenu();
}
const closePanel = (kind) => panels[kind]?.close();
const togglePanel = (kind) => (panels[kind] ? closePanel(kind) : openPanel(kind));

ipcMain.handle("panel:open", (_e, kind) => { openPanel(kind); });
ipcMain.handle("panel:close", (_e, kind) => { closePanel(kind); });
ipcMain.handle("panel:list", () => Object.keys(panels));
// main window -> panel window: the state to draw
ipcMain.on("panel:push", (_e, kind, state) => panels[kind]?.webContents.send("panel:state", state));
// panel window -> main window
ipcMain.on("panel:ready", (e) => { const k = kindOf(e.sender); if (k) toMain(k, { type: "ready" }); });
ipcMain.on("panel:closeSelf", (e) => { const k = kindOf(e.sender); if (k) closePanel(k); });
ipcMain.on("panel:action", (e, action) => {
  const k = kindOf(e.sender);
  if (!k || !action || typeof action.type !== "string") return;
  toMain(k, { type: "action", action });
  // Actions that open a form or show a bin happen in the main window: bring it forward.
  if (action.type === "showBin" || (action.type === "bom" && action.name === "addStock")) {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  }
});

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
    else quitting = false; // quit cancelled: panels closed from now on are really closed
  });

  // Panels that were open when the app was last closed come back (without stealing the focus).
  win.webContents.once("did-finish-load", () => {
    const open = loadConfig().windows || {};
    for (const k of Object.keys(PANELS)) if (open[k]?.open) openPanel(k, { background: true });
  });
  win.on("closed", () => {
    quitting = true;
    win = null;
    for (const w of Object.values(panels)) w.close();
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
        { label: "Edit cabinet setup (.cabinet.json)", click: () => shell.openPath(cabinetPath(csvPath())) },
        { label: "Edit settings (settings.json)", click: () => shell.openPath(CONFIG) },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { label: "PCB in a separate window", type: "checkbox", checked: !!panels.pcb, click: () => togglePanel("pcb") },
        { label: "BOM in a separate window", type: "checkbox", checked: !!panels.bom, click: () => togglePanel("bom") },
        { type: "separator" },
        { label: "Journal of changes", accelerator: "CmdOrCtrl+J", click: () => openPanel("journal") },
        { label: "Open journal file", click: openJournalFile },
      ],
    },
    { label: "View", submenu: [{ role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }, { role: "toggleDevTools" }] },
  ]);
  Menu.setApplicationMenu(menu);
}

migrateOldStorage();
app.on("before-quit", () => { quitting = true; });
app.whenReady().then(createWindow);
app.on("window-all-closed", () => app.quit());
