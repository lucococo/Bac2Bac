"use strict";

// ---------- state ----------
// Each CSV line is {id, cells}. S.base is the table as last loaded/saved, used to compute pending changes.
const S = {
  header: [], columns: [], rows: [], base: [], mtime: null, config: null,
  col: {}, drawers: [], open: null, selected: null, history: [], query: "", terms: [],
  ibom: null, bomSel: null, // loaded InteractiveHtmlBom and selected BOM line index
  layer: "F",               // PCB side shown (main window and detached PCB window)
  detached: new Set(),      // panels shown in their own window: "pcb", "bom", "journal"
  lastMode: null, ibomVersion: 0,
};
const BIN_RE = /^([A-Za-z]+)(\d+)$/;
const PALETTE = ["#f4f4f2", "#f2d31b", "#27a24a", "#d8262e", "#1f5fbf", "#f07c1b", "#7b3fb5", "#17a2b8", "#9aa3ad"];
let nextId = 1;
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const clone = (rows) => rows.map((r) => ({ id: r.id, cells: r.cells.slice() }));

// ---------- data ----------
async function load(keepView = true) {
  const d = await window.bac2bac.load();
  if (d.error) {
    $("csvPath").textContent = d.csvPath || "";
    return showBanner(`${d.error} — use File › Open CSV…`, false);
  }
  hideBanner();
  S.header = d.header;
  S.columns = d.columns; // the same names, normalised: "Boîtier" -> "boitier"
  S.rows = d.rows.map((cells) => ({ id: nextId++, cells }));
  S.base = clone(S.rows);
  S.mtime = d.mtime;
  S.config = d.config;
  S.history = [];
  S.col = {};
  d.header.forEach((_, i) => (S.col[d.columns[i]] = i));
  $("csvPath").textContent = d.csvPath;
  $("csvPath").title = d.csvPath;
  if (!keepView || !S.open) S.open = S.config.drawers[0]?.id || "A";
  render();
}

const outsideLabel = () => S.config.outsideLabel || "CARTE";
const f = (row, name) => (S.col[name] != null ? (row.cells[S.col[name]] || "").trim() : "");
const bacOf = (row) => f(row, "bac");
const rowById = (id) => S.rows.find((r) => r.id === id);
const parseBin = (bac) => {
  const m = BIN_RE.exec(bac);
  return m ? { drawer: m[1].toUpperCase(), n: +m[2] } : null;
};

function buildDrawers() {
  const byId = new Map();
  for (const d of S.config.drawers) byId.set(d.id, { ...d, bins: new Map() });
  for (const row of S.rows) {
    const p = parseBin(bacOf(row));
    if (!p) continue;
    if (!byId.has(p.drawer)) {
      byId.set(p.drawer, { id: p.drawer, name: "", color: "#b7bcc4", rows: 6, cols: 7, bins: new Map(), unconfigured: true });
    }
    const d = byId.get(p.drawer);
    if (!d.bins.has(p.n)) d.bins.set(p.n, []);
    d.bins.get(p.n).push(row.id);
  }
  for (const d of byId.values()) {
    const maxN = Math.max(0, ...d.bins.keys());
    d.capacity = Math.max(d.rows * d.cols, Math.ceil(maxN / d.cols) * d.cols);
  }
  S.drawers = [...byId.values()];
}
const drawer = (id) => S.drawers.find((d) => d.id === id);
const binIds = (bac) => {
  const p = parseBin(bac);
  return (p && drawer(p.drawer)?.bins.get(p.n)) || [];
};
const outsideIds = () => S.rows.filter((r) => !parseBin(bacOf(r))).map((r) => r.id);
const normBac = (bac) => {
  const p = parseBin(bac.trim());
  return p ? `${p.drawer}${p.n}` : bac.trim();
};

function firstFreeBin(drawerId) {
  const d = drawer(drawerId);
  if (!d) return null;
  for (let n = 1; n <= d.capacity; n++) if (!d.bins.has(n)) return `${d.id}${n}`;
  return null;
}

// ---------- mutations (all undoable, saved to CSV on demand) ----------
function mutate(label, fn) {
  const before = clone(S.rows);
  fn();
  S.history.push({ rows: before, label });
  toast(label);
  render();
}

function undo() {
  const h = S.history.pop();
  if (!h) return;
  S.rows = h.rows;
  toast(`Undone: ${h.label}`);
  render();
}

const setBac = (id, bac) => (rowById(id).cells[S.col.bac] = bac);

function moveTo(src, targetBac, stack) {
  const moving = src.ids;
  const occupants = binIds(targetBac).filter((i) => !moving.includes(i));
  if (moving.every((i) => bacOf(rowById(i)) === targetBac)) return;
  const swap = occupants.length && !stack;
  mutate(swap ? `Swapped ${targetBac} ⇄ ${src.bac}` : `${describe(moving)} → ${targetBac}`, () => {
    moving.forEach((i) => setBac(i, targetBac));
    if (swap) occupants.forEach((i) => setBac(i, src.bac));
  });
  S.selected = targetBac;
  render();
}

function moveToDrawer(src, drawerId) {
  const bac = firstFreeBin(drawerId);
  if (!bac) return toast(`Drawer ${drawerId} is full`);
  moveTo(src, bac, false);
}

function moveOutside(src) {
  const lbl = outsideLabel();
  if (src.ids.every((i) => !parseBin(bacOf(rowById(i))))) return;
  mutate(`${describe(src.ids)} → ${lbl}`, () => src.ids.forEach((i) => setBac(i, lbl)));
}

function describe(ids) {
  if (ids.length !== 1) return `${ids.length} parts`;
  const r = rowById(ids[0]) || S.base.find((b) => b.id === ids[0]);
  return [f(r, "type"), f(r, "valeur") || f(r, "mpn")].filter(Boolean).join(" ") || "part";
}

function pendingChanges() {
  const out = [];
  const baseById = new Map(S.base.map((r) => [r.id, r]));
  const nowIds = new Set(S.rows.map((r) => r.id));
  for (const r of S.rows) {
    const b = baseById.get(r.id);
    if (!b) out.push({ id: r.id, kind: "added", text: `+ ${describe([r.id])} in ${bacOf(r)}` });
    else if (r.cells.join("\u0000") !== b.cells.join("\u0000")) {
      const moved = bacOf(r) !== bacOf(b);
      const edited = r.cells.some((c, i) => i !== S.col.bac && c !== b.cells[i]);
      const parts = [];
      if (moved) parts.push(`${bacOf(b)} → ${bacOf(r)}`);
      if (edited) parts.push("edited");
      out.push({ id: r.id, kind: "changed", text: `${describe([r.id])}: ${parts.join(", ")}` });
    }
  }
  for (const b of S.base) {
    if (!nowIds.has(b.id)) out.push({ id: b.id, kind: "deleted", text: `− ${describe([b.id])} (was ${bacOf(b)})` });
  }
  return out;
}

// Save = review the changes first (to catch slips before they reach the file), then write the CSV
// and add an entry to the journal file next to it.
function save() {
  const changes = pendingChanges();
  if (!changes.length) return toast("Nothing to save");
  openReview(journalItems(), saveWarnings(), (note) => doSave(note));
}

async function doSave(note) {
  const items = journalItems();
  const n = pendingChanges().length;
  const baseIndex = new Map(S.base.map((r, i) => [r.id, i]));
  const d = await window.bac2bac.save({
    mtime: S.mtime,
    rows: S.rows.map((r) => r.cells),
    src: S.rows.map((r) => baseIndex.get(r.id) ?? null),
    journal: { note, items },
  });
  if (d.error) return showBanner(`Not saved: ${d.error}`, !!d.conflict);
  S.mtime = d.mtime;
  S.base = clone(S.rows);
  S.history = [];
  if (d.journalError) showBanner(d.journalError, false);
  else hideBanner();
  toast(`Saved ${n} change(s) to bacs.csv and to the journal (backup: bacs.csv.bak)`);
  render();
}

// ---------- journal: what changed, in words (written to <csv>.journal.md on save) ----------
const partLabel = (r) => [f(r, "type"), f(r, "valeur") || f(r, "mpn"), f(r, "boitier")].filter(Boolean).join(" ") || "part";
const MAIN_COLS = ["bac", "type", "valeur", "boitier"];
function extraFields(r) {
  const x = S.header.map((h, i) => (!MAIN_COLS.includes(S.columns[i]) && (r.cells[i] || "").trim()
    ? `${h.trim()} ${r.cells[i].trim()}` : null)).filter(Boolean);
  return x.length ? ` (${x.join(", ")})` : "";
}

// [{kind: move|swap|add|edit|delete, text}] for the unsaved changes.
function journalItems() {
  const baseById = new Map(S.base.map((r) => [r.id, r]));
  const nowIds = new Set(S.rows.map((r) => r.id));
  const moves = new Map(); // "from\u0000to" -> part labels
  const adds = [], edits = [], dels = [];
  for (const r of S.rows) {
    const b = baseById.get(r.id);
    if (!b) { adds.push({ kind: "add", text: `${partLabel(r)} → ${bacOf(r)}${extraFields(r)}` }); continue; }
    const from = bacOf(b), to = bacOf(r);
    if (from !== to) {
      const k = `${from}\u0000${to}`;
      moves.set(k, [...(moves.get(k) || []), partLabel(r)]);
    }
    const diffs = S.header.map((h, i) => (i !== S.col.bac && r.cells[i] !== b.cells[i]
      ? `${h.trim()} "${b.cells[i].trim()}" → "${r.cells[i].trim()}"` : null)).filter(Boolean);
    if (diffs.length) edits.push({ kind: "edit", text: `${partLabel(b)} in ${to}: ${diffs.join("; ")}` });
  }
  const items = [];
  const done = new Set();
  for (const [k, labels] of moves) {
    if (done.has(k)) continue;
    const [from, to] = k.split("\u0000");
    const back = moves.get(`${to}\u0000${from}`);
    if (back) {
      done.add(`${to}\u0000${from}`);
      items.push({ kind: "swap", text: `${from} ⇄ ${to}: ${labels.join(", ")} goes to ${to}, ${back.join(", ")} goes to ${from}` });
    } else items.push({ kind: "move", text: `${labels.join(", ")}: ${from} → ${to}` });
  }
  for (const b of S.base) {
    if (!nowIds.has(b.id)) dels.push({ kind: "delete", text: `${partLabel(b)}, was in ${bacOf(b)}${extraFields(b)}` });
  }
  return [...items, ...adds, ...edits, ...dels];
}

// Things worth a second look before saving.
function saveWarnings() {
  const out = [];
  const baseCount = new Map();
  for (const b of S.base) { const k = normBac(bacOf(b)); baseCount.set(k, (baseCount.get(k) || 0) + 1); }
  const baseById = new Map(S.base.map((r) => [r.id, r]));
  const changed = S.rows.filter((r) => { const b = baseById.get(r.id); return !b || r.cells.join("\u0000") !== b.cells.join("\u0000"); });
  // 1. several parts now share a bin that had fewer before
  const seen = new Set();
  for (const r of changed) {
    const bac = normBac(bacOf(r));
    if (!parseBin(bac) || seen.has(bac)) continue;
    seen.add(bac);
    const ids = binIds(bac);
    if (ids.length > 1 && ids.length > (baseCount.get(bac) || 0)) {
      out.push(`${bac} will hold ${ids.length} parts: ${ids.map((i) => partLabel(rowById(i))).join(", ")}`);
    }
  }
  // 2. a new / edited part that is already stocked somewhere else
  for (const r of changed) {
    const mpn = f(r, "mpn").toLowerCase();
    const twin = S.rows.find((o) => o.id !== r.id && (
      (mpn && f(o, "mpn").toLowerCase() === mpn) ||
      (!mpn && !f(o, "mpn") && f(r, "valeur") && f(r, "type").toUpperCase() === f(o, "type").toUpperCase() &&
        sameValue(f(r, "valeur"), f(o, "valeur")) && norm(f(r, "boitier")) === norm(f(o, "boitier")))));
    if (twin && normBac(bacOf(twin)) !== normBac(bacOf(r))) {
      out.push(`${partLabel(r)} (${bacOf(r)}) is also stocked in ${bacOf(twin)}`);
    }
  }
  // 3. deletions
  const nDel = S.base.filter((b) => !S.rows.some((r) => r.id === b.id)).length;
  if (nDel) out.push(`${nDel} part${nDel > 1 ? "s" : ""} will be removed from bacs.csv`);
  return out;
}

const KIND_LABEL = { move: "Move", swap: "Swap", add: "Add", edit: "Edit", delete: "Delete", drawer: "Drawer" };

function openReview(items, warnings, onConfirm) {
  const dlg = $("modal");
  dlg.replaceChildren();
  dlg.className = "wide";
  const form = el("form", "form review");
  form.append(el("h2", null, "Review before saving"));
  form.append(el("p", "muted review-intro",
    `${items.length} line${items.length > 1 ? "s" : ""} will be written to bacs.csv and added to the journal. ` +
    "Check that it is what you did (or will do) in the real drawers."));
  const ul = el("ul", "review-list");
  for (const it of items) {
    const li = el("li", `jl jl-${it.kind}`);
    li.append(el("span", "kind", KIND_LABEL[it.kind] || it.kind), el("span", "jl-text", it.text));
    ul.append(li);
  }
  form.append(ul);
  if (warnings.length) {
    const w = el("div", "review-warn");
    w.append(el("b", null, "⚠ Please check"));
    const wl = el("ul");
    warnings.forEach((x) => wl.append(el("li", null, x)));
    w.append(wl);
    form.append(w);
  }
  const lab = el("label", "field");
  lab.append(el("span", "field-label", "Note for the journal (optional)"));
  const note = el("textarea");
  note.rows = 2;
  note.placeholder = "Why? e.g. “Reorganised the 0603 capacitors”";
  note.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); form.requestSubmit(); } });
  lab.append(note);
  form.append(lab);
  const bar = el("div", "form-actions");
  const cancel = el("button", null, "Cancel");
  cancel.type = "button";
  cancel.onclick = () => dlg.close();
  const ok = el("button", "primary", "Save");
  ok.type = "submit";
  bar.append(el("span", "spacer"), cancel, ok);
  form.append(bar);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    dlg.close();
    onConfirm(note.value.trim());
  });
  dlg.append(form);
  dlg.showModal();
  ok.focus();
}

// ---------- parts: add / edit / delete ----------
function allValues(name) {
  return [...new Set(S.rows.map((r) => f(r, name)).filter(Boolean))].sort();
}

function freeBinsList() {
  const out = [outsideLabel()];
  for (const d of S.drawers) for (let n = 1; n <= d.capacity; n++) if (!d.bins.has(n)) out.push(`${d.id}${n}`);
  return out;
}

function openPartForm({ row = null, prefill = null, bac = null } = {}) {
  const editing = !!row;
  const src = row || prefill;
  const defaultBac = bac || (src && !editing ? firstFreeBin(parseBin(bacOf(src))?.drawer || S.open) : null)
    || (row ? bacOf(row) : null) || firstFreeBin(S.open) || outsideLabel();
  const fields = [{
    name: "bac", label: "Location", value: editing ? bacOf(row) : defaultBac, required: true,
    list: freeBinsList(), hint: `A bin such as ${S.open}12, or ${outsideLabel()} if it is not in the servante`,
  }];
  S.header.forEach((h, i) => {
    const key = S.columns[i];
    if (i === S.col.bac) return;
    fields.push({
      name: `c${i}`, label: h, value: src ? src.cells[i].trim() : "",
      list: ["type", "boitier"].includes(key) ? allValues(key) : null,
      placeholder: { type: "R, C, L, D, U, Y…", valeur: "10k, 100n, Green…", boitier: "0805, SOT-23-5…" }[key],
    });
  });

  openForm({
    title: editing ? `Edit part — ${bacOf(row)}` : "Add a part",
    submit: editing ? "Apply" : "Add part",
    fields,
    validate(v) {
      const loc = normBac(v.bac);
      if (/[\r\n]/.test(loc) || !loc) return "Location is required.";
      const p = parseBin(loc);
      if (p && !drawer(p.drawer)) return `There is no drawer ${p.drawer}. Create it first (+ New drawer).`;
      if (!p && loc.toUpperCase() !== outsideLabel().toUpperCase()) {
        return `Location must be a bin (e.g. ${S.open}12) or ${outsideLabel()}.`;
      }
      if (!S.header.some((_, i) => i !== S.col.bac && v[`c${i}`])) return "Fill in at least one field (value, MPN…).";
      const others = binIds(loc).filter((id) => id !== row?.id);
      if (p && others.length && !confirm(`Bin ${loc} already holds ${describe(others)}.\nPut this part in the same bin anyway?`)) {
        return `Bin ${loc} is occupied — choose another location.`;
      }
      return null;
    },
    onSubmit(v) {
      const loc = parseBin(normBac(v.bac)) ? normBac(v.bac) : outsideLabel();
      const cells = S.header.map((_, i) => (i === S.col.bac ? loc : v[`c${i}`].replace(/[\r\n]+/g, " ")));
      if (editing) {
        // cells beyond the header are not shown in the form: keep them
        mutate(`Edited ${describe([row.id])}`, () => (rowById(row.id).cells = [...cells, ...row.cells.slice(S.header.length)]));
      } else {
        const id = nextId++;
        mutate(`Added part in ${loc}`, () => S.rows.push({ id, cells }));
      }
      const p = parseBin(loc);
      if (p) S.open = p.drawer;
      S.selected = p ? loc : null;
      render();
    },
  });
}

function deletePart(id) {
  const r = rowById(id);
  if (!confirm(`Delete ${describe([id])} (${bacOf(r)}) from bacs.csv?\nNothing is written until you click Save.`)) return;
  mutate(`Deleted ${describe([id])}`, () => (S.rows = S.rows.filter((x) => x.id !== id)));
}

// ---------- drawers: add / edit / delete (saved immediately to settings.json) ----------
function nextDrawerLetter() {
  const used = new Set(S.drawers.map((d) => d.id));
  for (let c = 65; c <= 90; c++) if (!used.has(String.fromCharCode(c))) return String.fromCharCode(c);
  return "";
}

async function writeDrawers(drawers, journal = []) {
  const r = await window.bac2bac.saveConfig({ outsideLabel: outsideLabel(), drawers, journal: { items: journal } });
  if (r.error) return r.error;
  S.config = r.config;
  if (r.journalError) showBanner(r.journalError, false);
  return null;
}
const configOf = (d) => ({ id: d.id, name: d.name || "", color: d.color, rows: +d.rows, cols: +d.cols });

function openDrawerForm(existing = null) {
  const d = existing;
  const last = S.drawers[S.drawers.length - 1];
  const hasParts = d ? d.bins.size > 0 : false;
  openForm({
    title: d ? `Edit drawer ${d.id}` : "New drawer",
    submit: d ? "Apply" : "Create drawer",
    fields: [
      { name: "id", label: "Letter", value: d ? d.id : nextDrawerLetter(), required: true, readOnly: hasParts,
        hint: hasParts ? "The letter can't change while the drawer holds parts." : "Bins will be named <letter><number>, e.g. G1, G2…" },
      { name: "name", label: "Name", value: d ? d.name || "" : "", placeholder: "e.g. Transistors" },
      { name: "color", label: "Color", type: "color", value: d ? d.color : PALETTE[S.drawers.length % PALETTE.length], swatches: PALETTE },
      { name: "cols", label: "Bins across", type: "number", min: 1, max: 30, value: d ? d.cols : last?.cols || 7, required: true },
      { name: "rows", label: "Bins deep", type: "number", min: 1, max: 30, value: d ? d.rows : last?.rows || 6, required: true },
    ],
    extra: d ? [{
      label: "Delete drawer", cls: "danger",
      onClick: async () => {
        if (hasParts) { alert(`Drawer ${d.id} still holds ${d.bins.size} bin(s). Move or delete its parts first.`); return false; }
        if (!confirm(`Delete drawer ${d.id}?`)) return false;
        const err = await writeDrawers(S.drawers.filter((x) => x.id !== d.id && !x.unconfigured).map(configOf),
          [{ kind: "drawer", text: `Drawer ${d.id}${d.name ? ` “${d.name}”` : ""} deleted` }]);
        if (err) { alert(err); return false; }
        S.open = S.config.drawers[0]?.id || null;
        render();
        toast(`Drawer ${d.id} deleted`);
      },
    }] : [],
    validate(v) {
      const id = v.id.toUpperCase();
      if (!/^[A-Z]+$/.test(id)) return "The letter must be A–Z (letters only).";
      if (id !== d?.id && S.drawers.some((x) => x.id === id && !x.unconfigured)) return `Drawer ${id} already exists.`;
      if (id === outsideLabel().toUpperCase()) return `${outsideLabel()} is reserved for parts outside the servante.`;
      if (!(+v.cols >= 1 && +v.cols <= 30 && +v.rows >= 1 && +v.rows <= 30)) return "Bins across / deep must be between 1 and 30.";
      return null;
    },
    async onSubmit(v) {
      const nd = { id: v.id.toUpperCase(), name: v.name, color: v.color, rows: +v.rows, cols: +v.cols };
      let list = S.drawers.filter((x) => !x.unconfigured || x.id === d?.id).map(configOf);
      if (d) list = list.map((x) => (x.id === d.id ? nd : x));
      else list.push(nd);
      // An auto-detected drawer (letter used in the CSV but missing from settings.json) gets added too.
      if (d?.unconfigured && !list.some((x) => x.id === nd.id)) list.push(nd);
      let journal;
      if (!d || d.unconfigured) {
        journal = [{ kind: "drawer", text: `Drawer ${nd.id} ${d ? "added to the settings" : "created"}: “${nd.name}”, ${nd.cols} × ${nd.rows} bins, colour ${nd.color}` }];
      } else {
        const diffs = [];
        if (d.id !== nd.id) diffs.push(`letter ${d.id} → ${nd.id}`);
        if ((d.name || "") !== nd.name) diffs.push(`name “${d.name || ""}” → “${nd.name}”`);
        if (d.cols !== nd.cols || d.rows !== nd.rows) diffs.push(`size ${d.cols} × ${d.rows} → ${nd.cols} × ${nd.rows} bins`);
        if (String(d.color).toLowerCase() !== nd.color.toLowerCase()) diffs.push(`colour ${d.color} → ${nd.color}`);
        journal = diffs.length ? [{ kind: "drawer", text: `Drawer ${nd.id} edited: ${diffs.join("; ")}` }] : [];
      }
      const err = await writeDrawers(list, journal);
      if (err) return err;
      S.open = nd.id;
      render();
      toast(d ? `Drawer ${nd.id} updated` : `Drawer ${nd.id} created`);
      return null;
    },
  });
}

// ---------- iBOM: values, packages, matching to bacs.csv ----------
const MULT = { p: 1e-12, n: 1e-9, u: 1e-6, "µ": 1e-6, m: 1e-3, "": 1, R: 1, r: 1, k: 1e3, K: 1e3, M: 1e6, G: 1e9 };
// "100nF", "2.2uF", "2u2", "4k7", "49R9", "100", "0R" -> number (base unit); anything else -> null
function parseValue(s) {
  let t = String(s || "").trim().replace(/\s+/g, "").replace(/(ohms?|Ω)$/i, "");
  t = t.replace(/^([\d.,]+[pnuµmkKMGRr]?\d*)[FH]$/, "$1");
  const m = /^(\d+)(?:[.,](\d+))?([pnuµmkKMGRr]?)(\d*)$/.exec(t);
  if (!m || (m[2] && m[4])) return null;
  return parseFloat(`${m[1]}.${m[2] || m[4] || 0}`) * MULT[m[3]];
}
// number -> bacs.csv style: 100R, 49R9, 4k7, 1M, 100n, 2u2, 10p
function formatValue(v, type) {
  if (v === 0) return type === "R" ? "0R" : "0";
  const P = [["G", 1e9], ["M", 1e6], ["k", 1e3], ["", 1], ["m", 1e-3], ["u", 1e-6], ["n", 1e-9], ["p", 1e-12]];
  for (const [p, m] of P) {
    if (v >= m * 0.9999999) {
      const [i, d] = String(+(v / m).toPrecision(4)).split(".");
      const sep = p || (type === "R" ? "R" : ".");
      return d ? `${i}${sep}${d}` : `${i}${p || (type === "R" ? "R" : "")}`;
    }
  }
  return String(v);
}
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9µ]/g, "");
const IMPERIAL_RE = /(?:^|[^0-9])(01005|0201|0402|0603|0805|1008|1206|1210|1806|1812|2010|2220|2512)(?:[^0-9]|$)/;
// KiCad footprint name -> short package: C_0603_1608Metric… -> 0603, TSSOP-28_4.4x9.7mm… -> TSSOP-28
function pkgOf(fp) {
  const m = IMPERIAL_RE.exec(fp || "");
  if (m) return m[1];
  const first = String(fp || "").split("_")[0];
  return /\d/.test(first) ? first : fp || "";
}
function pkgMatch(boitier, fp) {
  if (!boitier) return true;
  if (/^\d{4,5}$/.test(boitier)) return IMPERIAL_RE.exec(fp || "")?.[1] === boitier;
  return norm(fp).includes(norm(boitier)) || norm(boitier) === norm(pkgOf(fp));
}
function sameValue(a, b) {
  if (!a || !b) return false;
  const x = parseValue(a), y = parseValue(b);
  if (x != null && y != null) return Math.abs(x - y) <= 1e-9 * Math.max(Math.abs(x), Math.abs(y));
  return norm(a) === norm(b);
}
const refType = (ref) => (/^[A-Za-z]+/.exec(ref || "")?.[0] || "").toUpperCase();

// Find where a BOM line is stored. The inventory (the CURRENT bacs.csv) is the reference: the iBOM's Bac column
// is a snapshot taken when the iBOM was generated and may be old, so on its own it never places a part.
// It only breaks ties when the part is stocked in several places.
function matchGroup(g) {
  const eq = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
  const hint = g.ibomBac && g.ibomBac !== "?" ? normBac(g.ibomBac) : null;
  const prefer = (rows) => rows.find((r) => hint && normBac(bacOf(r)) === hint) ||
    rows.find((r) => parseBin(bacOf(r))) || rows[0];
  let rows;
  if (g.mpn) {
    rows = S.rows.filter((r) => eq(f(r, "mpn"), g.mpn));
    if (rows.length) return { row: prefer(rows), via: "MPN" };
  }
  if (g.farnell) {
    rows = S.rows.filter((r) => eq(f(r, "farnell"), g.farnell));
    if (rows.length) return { row: prefer(rows), via: "Farnell code" };
  }
  rows = S.rows.filter((r) => {
    const t = f(r, "type").toUpperCase();
    if (t && g.type && t !== g.type) return false;
    const valueOk = sameValue(g.value, f(r, "valeur")) || (!!norm(g.value) && norm(g.value) === norm(f(r, "mpn")));
    return valueOk && pkgMatch(f(r, "boitier"), g.footprint);
  });
  if (rows.length) return { row: prefer(rows), via: "value + package" };
  return null;
}

const staleText = (g) => `The iBOM (maybe old) says ${g.stale}, which now holds ${g.staleNow} in bacs.csv. ` +
  (g.bac ? `bacs.csv has this part in ${g.bac}.` : "This part is not in bacs.csv: add it (+ Stock or drag it onto a bin).");

function computeMatches() {
  for (const g of S.ibom.groups) {
    const m = matchGroup(g);
    g.rowId = m?.row?.id ?? null;
    g.bac = m ? (m.row ? normBac(bacOf(m.row)) : m.bac) : null;
    g.via = m?.via || null;
    g.status = !g.bac ? "missing" : parseBin(g.bac) ? "stock" : "outside";
    g.stale = S.ibom.hasBac && g.ibomBac && g.ibomBac !== "?" && normBac(g.ibomBac) !== g.bac ? g.ibomBac : null;
    // what bacs.csv has in the bin the (old) iBOM points to
    g.staleNow = g.stale ? (() => {
      const ids = parseBin(normBac(g.stale)) ? binIds(normBac(g.stale)) : [];
      return ids.length ? ids.map((i) => partLabel(rowById(i))).join(", ") : "nothing";
    })() : null;
  }
}

const groupKey = (g) => `${g.value}|${g.footprint}`;
// Storage keys keep the "servante." prefix of the app's former name, so data migrated from it is still found.
function loadPicked(p) {
  try { return new Set(JSON.parse(localStorage.getItem(`servante.picked:${p}`) || "[]")); } catch { return new Set(); }
}
function togglePicked(g) {
  const k = groupKey(g);
  S.ibom.picked.has(k) ? S.ibom.picked.delete(k) : S.ibom.picked.add(k);
  localStorage.setItem(`servante.picked:${S.ibom.path}`, JSON.stringify([...S.ibom.picked]));
  render();
}
const isPicked = (g) => S.ibom.picked.has(groupKey(g));

function setIbomData(data) {
  if (!data) {
    S.ibom = null;
    S.bomSel = null;
    pcbView.setData(null);
    return render();
  }
  if (data.error) {
    showBanner(data.error, false);
    return;
  }
  const fields = (data.config.fields || []).map((x) => String(x).toLowerCase());
  const F = Object.fromEntries(["value", "footprint", "bac", "mpn", "farnell"].map((k) => [k, fields.indexOf(k)]));
  const pcb = data.pcb;
  const groups = pcb.bom.both.map((g, i) => {
    const vals = pcb.bom.fields[g[0][1]] || [];
    const get = (k) => (F[k] >= 0 && vals[F[k]] != null ? String(vals[F[k]]).trim() : "");
    const refs = g.map((x) => x[0]);
    return {
      i, refs, fps: g.map((x) => x[1]), type: refType(refs[0]),
      value: get("value"), footprint: get("footprint"), ibomBac: get("bac"), mpn: get("mpn"), farnell: get("farnell"),
    };
  });
  const prev = S.ibom;
  S.ibom = {
    path: data.path, name: data.name, meta: pcb.metadata || {}, pcb, groups,
    hasBac: F.bac >= 0, fpGroup: new Map(), picked: loadPicked(data.path),
    filter: prev?.filter || "all", sort: prev?.sort || "bin", version: ++S.ibomVersion,
  };
  groups.forEach((g) => g.fps.forEach((k) => S.ibom.fpGroup.set(k, g.i)));
  if (prev?.path !== data.path) {
    S.bomSel = null;
    toast(`iBOM loaded: ${data.name}`);
  } else toast("iBOM changed on disk — reloaded");
  hideBanner();
  pcbView.setData(pcb);
  render();
}

function selectGroup(i) {
  S.bomSel = i;
  const g = S.ibom.groups[i];
  if (g) {
    const p = g.bac && parseBin(g.bac);
    if (p && drawer(p.drawer)) { S.open = p.drawer; S.selected = `${p.drawer}${p.n}`; }
    else if (g.rowId) S.selected = `row:${g.rowId}`;
    else S.selected = null;
    const layers = new Set(g.fps.map((k) => S.ibom.pcb.footprints[k].layer));
    if (!layers.has(S.layer)) setLayer([...layers][0]);
  }
  render();
  document.querySelector(".bom-row.selected")?.scrollIntoView({ block: "nearest" });
}

function groupForSelection() {
  if (!S.ibom || !S.selected) return null;
  if (S.selected.startsWith("row:")) {
    const id = +S.selected.slice(4);
    return S.ibom.groups.find((g) => g.rowId === id)?.i ?? null;
  }
  return S.ibom.groups.find((g) => g.bac === S.selected)?.i ?? null;
}

function suggestBin(type) {
  const counts = new Map();
  for (const r of S.rows) {
    const p = parseBin(bacOf(r));
    if (p && f(r, "type").toUpperCase() === type) counts.set(p.drawer, (counts.get(p.drawer) || 0) + 1);
  }
  const order = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([d]) => d);
  for (const d of [...order, S.open, ...S.drawers.map((x) => x.id)]) {
    const bac = d && firstFreeBin(d);
    if (bac) return bac;
  }
  return outsideLabel();
}

// "+ Stock": add a BOM line that is not in bacs.csv yet, pre-filled in the CSV's own style.
function stockCells(g, bac = "") {
  const v = parseValue(g.value);
  const valeur = ["R", "C", "L"].includes(g.type) && v != null ? formatValue(v, g.type) : g.type === "U" && g.mpn ? "" : g.value;
  return S.columns.map((name) => ({
    bac, type: g.type, valeur, boitier: pkgOf(g.footprint), mpn: g.mpn, farnell: g.farnell,
  }[name] ?? ""));
}
function addGroupToStock(g) {
  S.bomSel = g.i;
  openPartForm({ prefill: { id: -1, cells: stockCells(g) }, bac: suggestBin(g.type) });
}

// A BOM line that is not in bacs.csv yet, dropped on a bin / drawer front / the outside list:
// added straight away, pre-filled like "+ Stock" (undoable, reviewed at Save).
function placeGroup(i, bac) {
  const g = S.ibom?.groups[i];
  if (!g || g.status !== "missing") return;
  if (!bac) return toast("This drawer is full");
  const p = parseBin(bac);
  const others = p ? binIds(bac) : [];
  if (others.length && !confirm(`Bin ${bac} already holds ${describe(others)}.
Put ${g.value || g.mpn || "this part"} in the same bin anyway?`)) return;
  const id = nextId++;
  const row = { id, cells: stockCells(g, bac) };
  mutate(`Added ${partLabel(row)} in ${bac}`, () => S.rows.push(row));
  if (p) { S.open = p.drawer; S.selected = bac; } else S.selected = `row:${id}`;
  S.bomSel = i;
  render();
}

function matchesGroup(g) {
  if (!S.query) return false;
  const hay = [g.refs.join(" "), g.value, g.footprint, g.mpn, g.farnell, g.bac || ""].join(" ").toLowerCase();
  return S.terms.every((t) => hay.includes(t.text) || valueMatches(t, g.value, g.type));
}

function setLayer(l) {
  S.layer = l;
  pcbView.setLayer(l);
  $("layerF").classList.toggle("active", l === "F");
  $("layerB").classList.toggle("active", l === "B");
  syncPanels();
}

// {text, cls, color, fg} of the bin chip of a BOM line
function chipInfo(g) {
  if (g.status === "stock") {
    const c = drawer(parseBin(g.bac).drawer)?.color || "#dddddd";
    return { text: g.bac, color: c, fg: textColor(c) };
  }
  return g.status === "outside" ? { text: g.bac, cls: "outside" } : { text: "?", cls: "missing" };
}
const binChip = (g) => bomChip(chipInfo(g));

const bomActions = {
  select: (i) => S.ibom?.groups[i] && selectGroup(i),
  toggle: (i) => S.ibom?.groups[i] && togglePicked(S.ibom.groups[i]),
  addStock: (i) => S.ibom?.groups[i] && addGroupToStock(S.ibom.groups[i]),
  filter: (k) => { if (S.ibom) { S.ibom.filter = k; render(); } },
  sort: (v) => { if (S.ibom) { S.ibom.sort = v; render(); } },
};

function renderBom() {
  const on = !!S.ibom;
  document.body.classList.toggle("ibom", on);
  document.body.classList.toggle("pcb-out", S.detached.has("pcb"));
  document.body.classList.toggle("bom-out", S.detached.has("bom"));
  const mode = layoutMode();
  if (mode !== S.lastMode) { S.lastMode = mode; applyWidths(); }
  $("bomPanel").hidden = !on || S.detached.has("bom");
  $("pcbPanel").hidden = !on || S.detached.has("pcb");
  $("hint").hidden = on;
  if (!on) return;
  $("pcbTitle").textContent = S.ibom.meta.title || "PCB";
  if (!S.detached.has("bom")) renderBomPanel($("bomPanel"), bomView(), bomActions);
}

// Everything the BOM panel shows, as plain data (also sent to a detached BOM window).
function bomView() {
  const I = S.ibom;
  const count = (st) => I.groups.filter((g) => g.status === st).length;
  const parts = I.groups.reduce((n, g) => n + g.refs.length, 0);
  const picked = I.groups.filter(isPicked).length;
  const drawerIdx = new Map(S.drawers.map((d, i) => [d.id, i]));
  const rank = { stock: 0, outside: 1, missing: 2 };
  let list = I.groups.filter((g) => I.filter === "all" || (I.filter === "stock" ? g.status === "stock" : g.status !== "stock"));
  if (I.sort === "bin") {
    list = list.slice().sort((a, b) => {
      if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status];
      if (a.status === "stock") {
        const pa = parseBin(a.bac), pb = parseBin(b.bac);
        return (drawerIdx.get(pa.drawer) ?? 99) - (drawerIdx.get(pb.drawer) ?? 99) || pa.n - pb.n;
      }
      return a.i - b.i;
    });
  }

  return {
    title: [I.meta.title || I.name, I.meta.revision && `rev ${I.meta.revision}`].filter(Boolean).join(" · "),
    path: I.path,
    stats: `${I.groups.length} lines · ${parts} parts · ${count("stock")} in servante · ` +
      `${count("outside")} ${outsideLabel()} · ${count("missing")} missing` + (picked ? ` · ${picked} picked` : ""),
    filter: I.filter, sort: I.sort, sel: S.bomSel,
    rows: list.map((g) => ({
      i: g.i, status: g.status, chip: chipInfo(g),
      value: g.value || g.mpn || "—", pkg: pkgOf(g.footprint), refs: g.refs.join(" "), qty: g.refs.length,
      stale: g.stale ? staleText(g) : null,
      tip: [g.refs.join(", "), g.footprint, g.mpn && `MPN: ${g.mpn}`, g.via && `Found by ${g.via}`].filter(Boolean).join("\n"),
      picked: isPicked(g), selected: S.bomSel === g.i, hit: S.query ? matchesGroup(g) : null,
    })),
  };
}

function pcbMarks() {
  const highlight = new Set(), need = new Set(), picked = new Set();
  for (const g of S.ibom.groups) {
    if (g.i === S.bomSel || (g.bac && g.bac === S.selected)) g.fps.forEach((k) => highlight.add(k));
    if (S.query && matchesGroup(g)) g.fps.forEach((k) => need.add(k));
    if (isPicked(g)) g.fps.forEach((k) => picked.add(k));
  }
  return { highlight, need, picked };
}

function renderPcbMarks() {
  if (S.ibom && !S.detached.has("pcb")) pcbView.setMarks(pcbMarks());
}

// Tooltip of footprint k on the board
function pcbLabel(k) {
  const fp = S.ibom.pcb.footprints[k];
  const g = S.ibom.groups[S.ibom.fpGroup.get(k)];
  return g
    ? `${fp.ref} · ${g.value || g.mpn} · ${pkgOf(g.footprint)} → ${g.status === "missing" ? "not in stock" : g.bac}`
    : `${fp.ref} (not in BOM)`;
}

// A part clicked on the board (k = footprint index, -1 = nothing)
function pcbSelect(k) {
  if (!S.ibom) return;
  const gi = k >= 0 ? S.ibom.fpGroup.get(k) : undefined;
  if (gi == null) { S.bomSel = null; S.selected = null; render(); return; }
  selectGroup(gi);
}

// ---------- detached panels (separate windows) ----------
// The main window keeps the state and pushes what each open panel window has to draw.
let pcbSentVersion = null; // iBOM version whose board data the PCB window already has
function syncPanels() {
  if (S.detached.has("pcb")) {
    const I = S.ibom;
    const st = { hasIbom: !!I, layer: S.layer };
    if (I) {
      st.title = I.meta.title || "PCB";
      if (pcbSentVersion !== I.version) { st.pcb = I.pcb; pcbSentVersion = I.version; }
      const m = pcbMarks();
      st.marks = { highlight: [...m.highlight], need: [...m.need], picked: [...m.picked] };
      st.labels = I.pcb.footprints.map((_, k) => pcbLabel(k));
    } else pcbSentVersion = null;
    window.bac2bac.pushPanel("pcb", st);
  }
  if (S.detached.has("bom")) window.bac2bac.pushPanel("bom", S.ibom ? { hasIbom: true, view: bomView() } : { hasIbom: false });
  if (S.detached.has("journal")) {
    window.bac2bac.pushPanel("journal", {
      csvPath: $("csvPath").textContent,
      pending: S.config ? journalItems() : [],
      drawers: S.drawers.map((d) => ({ id: d.id, name: d.name || "", color: d.color, fg: textColor(d.color) })),
    });
  }
}

function showBin(bac) {
  const p = parseBin(normBac(bac || ""));
  if (!p || !drawer(p.drawer)) return toast(`No bin ${bac}`);
  S.open = p.drawer;
  S.selected = `${p.drawer}${p.n}`;
  S.bomSel = groupForSelection();
  render();
}

function onPanelAction(kind, a) {
  if (a.type === "pcbSelect") pcbSelect(+a.k);
  else if (a.type === "layer" && (a.layer === "F" || a.layer === "B")) setLayer(a.layer);
  else if (a.type === "bom" && Object.hasOwn(bomActions, a.name)) bomActions[a.name](a.arg);
  else if (a.type === "showBin") showBin(String(a.bac));
}

window.bac2bac.onPanel((kind, ev) => {
  if (ev.type === "opened") { S.detached.add(kind); if (kind === "pcb") pcbSentVersion = null; render(); }
  else if (ev.type === "closed") { S.detached.delete(kind); render(); }
  else if (ev.type === "ready") { if (kind === "pcb") pcbSentVersion = null; syncPanels(); }
  else if (ev.type === "action") onPanelAction(kind, ev.action);
});

function groupCard(g) {
  const card = el("div", "group-card");
  const h = el("h3");
  h.append(binChip(g), el("span", null, ` ${g.value || g.mpn || "—"} ×${g.refs.length}`));
  card.append(h);
  const dl = el("dl");
  const row = (k, v) => { if (v) dl.append(el("dt", null, k), el("dd", null, v)); };
  row("Refs", g.refs.join(" "));
  row("Footprint", g.footprint);
  row("MPN", g.mpn);
  row("Farnell", g.farnell);
  row("Location", g.status === "missing" ? "Not in bacs.csv" : `${g.bac}  (found by ${g.via})`);
  if (g.stale) row("iBOM said", `${g.stale} — ignored: bacs.csv has ${g.staleNow} there`);
  card.append(dl);
  const acts = el("div", "card-actions");
  const pk = el("button", "small", isPicked(g) ? "✓ Picked" : "Mark picked");
  pk.onclick = () => togglePicked(g);
  acts.append(pk);
  if (g.status === "missing") {
    const add = el("button", "small primary", "+ Add to servante");
    add.onclick = () => addGroupToStock(g);
    acts.append(add);
  }
  card.append(acts);
  return card;
}

// ---------- generic modal form ----------
function openForm(o) {
  const dlg = $("modal");
  dlg.replaceChildren();
  dlg.className = "";
  const form = el("form", "form");
  form.append(el("h2", null, o.title));
  const inputs = {};
  for (const fd of o.fields) {
    const lab = el("label", "field");
    lab.append(el("span", "field-label", fd.label));
    const inp = el("input");
    inp.type = fd.type || "text";
    inp.name = fd.name;
    inp.value = fd.value ?? "";
    if (fd.required) inp.required = true;
    if (fd.readOnly) inp.readOnly = true;
    if (fd.min != null) inp.min = fd.min;
    if (fd.max != null) inp.max = fd.max;
    if (fd.placeholder) inp.placeholder = fd.placeholder;
    if (inp.type === "text") { inp.autocomplete = "off"; inp.spellcheck = false; }
    if (fd.list) {
      const dl = el("datalist");
      dl.id = `dl-${fd.name}`;
      fd.list.forEach((v) => { const op = el("option"); op.value = v; dl.append(op); });
      inp.setAttribute("list", dl.id);
      lab.append(dl);
    }
    if (fd.swatches) {
      const row = el("span", "swatches");
      row.append(inp);
      for (const c of fd.swatches) {
        const b = el("button", "swatch");
        b.type = "button";
        b.style.setProperty("--c", c);
        b.title = c;
        b.onclick = () => (inp.value = c);
        row.append(b);
      }
      lab.append(row);
    } else lab.append(inp);
    if (fd.hint) lab.append(el("small", "field-hint", fd.hint));
    inputs[fd.name] = inp;
    form.append(lab);
  }
  const err = el("p", "form-error");
  form.append(err);
  const bar = el("div", "form-actions");
  for (const b of o.extra || []) {
    const btn = el("button", b.cls, b.label);
    btn.type = "button";
    btn.onclick = async () => { if ((await b.onClick()) !== false) dlg.close(); };
    bar.append(btn);
  }
  const cancel = el("button", null, "Cancel");
  cancel.type = "button";
  cancel.onclick = () => dlg.close();
  const ok = el("button", "primary", o.submit);
  ok.type = "submit";
  bar.append(el("span", "spacer"), cancel, ok);
  form.append(bar);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const v = {};
    for (const k in inputs) v[k] = inputs[k].value.trim();
    const msg = o.validate?.(v) || (await o.onSubmit(v));
    if (msg) { err.textContent = msg; return; }
    dlg.close();
  });
  dlg.append(form);
  dlg.showModal();
  const first = form.querySelector("input:not([readonly])");
  first?.focus();
  first?.select?.();
}

// ---------- copy as label text (to paste in DYMO Connect or any label software) ----------
// The ticked fields (remembered by column name) are copied one per line, without the empty ones.
const LABEL_KEY = "bac2bac.labelFields";
const colKey = (i) => S.columns[i];
function labelFields() {
  try {
    const v = JSON.parse(localStorage.getItem(LABEL_KEY));
    if (Array.isArray(v)) return new Set(v);
  } catch { /* use the default */ }
  return new Set(S.header.map((_, i) => colKey(i)).filter((k) => k !== "farnell"));
}
function setLabelField(key, on) {
  const s = labelFields();
  if (on) s.add(key); else s.delete(key);
  localStorage.setItem(LABEL_KEY, JSON.stringify([...s]));
}
function labelText(row) {
  const on = labelFields();
  return S.header.map((_, i) => (on.has(colKey(i)) ? (row.cells[i] || "").trim() : "")).filter(Boolean).join("\n");
}
async function copyLabel(ids) {
  const text = ids.map((id) => labelText(rowById(id))).filter(Boolean).join("\n");
  if (!text) return toast("Nothing to copy: tick at least one filled field");
  try {
    await navigator.clipboard.writeText(text);
    toast(`Copied: ${text.replace(/\n/g, " · ")}`);
  } catch (err) {
    toast(`Could not copy: ${err.message}`);
  }
}
// All the labels of a drawer in one CSV (ticked fields as columns), for the "import data" of DYMO Connect.
async function exportLabels(d) {
  const on = labelFields();
  const cols = S.header.map((_, i) => i).filter((i) => on.has(colKey(i)));
  if (!cols.length) return toast("Nothing to export: tick at least one field in the details panel");
  const ids = [...d.bins.keys()].sort((a, b) => a - b).flatMap((n) => d.bins.get(n));
  const rows = ids.map((id) => cols.map((i) => (rowById(id).cells[i] || "").trim())).filter((r) => r.some(Boolean));
  if (!rows.length) return toast(`Nothing to export in drawer ${d.id}`);
  const r = await window.bac2bac.exportLabels({ drawer: d.id, rows: [cols.map((i) => S.header[i].trim()), ...rows] });
  if (r.error) return showBanner(r.error, false);
  if (r.path) toast(`${rows.length} label${rows.length > 1 ? "s" : ""} exported to ${r.path}`);
}
const selectedIds = () => (!S.selected ? [] : S.selected.startsWith("row:") ? [+S.selected.slice(4)] : binIds(S.selected));

// ---------- drag & drop ----------
let drag = null;
let hoverTimer = null;

function makeDraggable(node, getSrc) {
  node.draggable = true;
  node.addEventListener("dragstart", (e) => {
    drag = getSrc();
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", drag.bac);
    node.classList.add("dragging");
  });
  node.addEventListener("dragend", () => {
    node.classList.remove("dragging");
    drag = null;
    clearTimeout(hoverTimer);
  });
}

// BOM lines not in stock can be dragged (also from the detached BOM window): they carry this type.
const GROUP_MIME = "application/x-bac2bac-group";
const isGroupDrag = (e) => [...(e.dataTransfer?.types || [])].includes(GROUP_MIME);

// onDrop(src, ctrl) for parts being moved; onGroup(i) for a BOM line being added to stock.
function makeDropTarget(node, onDrop, onHover, onGroup) {
  const accepts = (e) => !!drag || (!!onGroup && isGroupDrag(e));
  node.addEventListener("dragover", (e) => {
    if (!accepts(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    node.classList.add("drop-over");
  });
  node.addEventListener("dragenter", (e) => {
    if (accepts(e) && onHover) {
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(onHover, 600);
    }
  });
  node.addEventListener("dragleave", (e) => {
    if (node.contains(e.relatedTarget)) return;
    node.classList.remove("drop-over");
    clearTimeout(hoverTimer);
  });
  node.addEventListener("drop", (e) => {
    e.preventDefault();
    node.classList.remove("drop-over");
    clearTimeout(hoverTimer);
    if (drag) onDrop(drag, e.ctrlKey || e.metaKey);
    else if (onGroup && isGroupDrag(e)) {
      const i = parseInt(e.dataTransfer.getData(GROUP_MIME), 10);
      if (Number.isInteger(i)) onGroup(i);
    }
  });
}

// ---------- search ----------
// Each word must be found as text, or be an equivalent value: 0.1uF finds 100n, 4700 finds 4k7.
// Case matters for values only (1m is not 1M), so the terms keep the text as it was typed.
function searchTerms(raw) {
  const joined = raw.trim().replace(/(\d)\s+(?=(?:[pnuµmkKMG][FfHh]|[mkKMG]?(?:ohms?|Ω))(?:\s|$))/g, "$1"); // "100 nF"
  return joined.split(/\s+/).filter(Boolean).map((t) => {
    const text = t.toLowerCase();
    if (/^0\d/.test(t)) return { text, value: null }; // 0805 is a package, not 805 ohms
    const type = /f$/i.test(t) ? "C" : /h$/i.test(t) ? "L" : /(ohms?|Ω)$/i.test(t) ? "R" : null;
    const value = t.replace(/([\dpnuµm])[fh]$/i, "$1");
    return { text, value: parseValue(value) == null ? null : value, type };
  });
}
const valueMatches = (term, value, type) => term.value != null && sameValue(term.value, value) &&
  (!term.type || !type || type.toUpperCase().startsWith(term.type));

function matches(id) {
  if (!S.query) return false;
  const r = rowById(id);
  return S.terms.every((t) => r.cells.some((c) => c.toLowerCase().includes(t.text)) || valueMatches(t, f(r, "valeur"), f(r, "type")));
}

// ---------- rendering ----------
function textColor(hex) {
  const n = parseInt(hex.replace("#", ""), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "#1d2229" : "#ffffff";
}

function render() {
  if (!S.config) return; // CSV not loaded yet
  buildDrawers();
  if (!drawer(S.open)) S.open = S.drawers[0]?.id || null;
  if (S.ibom) computeMatches();
  const pending = pendingChanges();
  const touched = new Set(pending.map((c) => c.id));
  renderBom();
  renderCabinet();
  renderTray(touched);
  renderOutside(touched);
  renderDetails(pending);
  renderToolbar(pending);
  renderPcbMarks();
  syncPanels();
}

// bin -> {qty, picked} for the loaded iBOM
function neededBins() {
  const m = new Map();
  if (!S.ibom) return m;
  for (const g of S.ibom.groups) {
    if (g.status !== "stock") continue;
    const e = m.get(g.bac) || { qty: 0, lines: 0, picked: 0 };
    e.qty += g.refs.length;
    e.lines++;
    if (isPicked(g)) e.picked++;
    m.set(g.bac, e);
  }
  return m;
}

function renderToolbar(pending) {
  const n = pending.length;
  $("pending").textContent = n ? `${n} unsaved change${n > 1 ? "s" : ""}` : "All saved";
  $("pending").classList.toggle("dirty", n > 0);
  $("saveBtn").disabled = !n;
  $("revertBtn").disabled = !n;
  $("undoBtn").disabled = !S.history.length;
}

function renderCabinet() {
  const cab = $("cabinet");
  cab.replaceChildren();
  cab.append(el("div", "cabinet-top"));
  const need = neededBins();
  for (const d of S.drawers) {
    const hits = S.query ? [...d.bins.values()].flat().filter(matches).length : 0;
    const needHere = [...need.entries()].filter(([bac, e]) => parseBin(bac).drawer === d.id && e.picked < e.lines).length;
    const front = el("button", "drawer-front" + (d.id === S.open ? " open" : ""));
    front.style.setProperty("--c", d.color);
    front.style.setProperty("--fg", textColor(d.color));
    const label = el("span", "label-card");
    label.append(el("b", null, d.id), el("span", null, d.name || (d.unconfigured ? "(not configured)" : "")));
    front.append(label, el("span", "handle"));
    if (needHere) {
      const b = el("span", "need-badge", String(needHere));
      b.title = `${needHere} bin(s) needed for this board`;
      front.append(b);
    }
    front.append(el("span", "count", `${d.bins.size}/${d.capacity}`));
    if (hits) front.append(el("span", "hits", String(hits)));
    front.addEventListener("click", () => { S.open = d.id; render(); });
    front.addEventListener("dblclick", () => openDrawerForm(d));
    makeDropTarget(front, (src) => moveToDrawer(src, d.id), () => { S.open = d.id; render(); },
      (i) => placeGroup(i, firstFreeBin(d.id)));
    cab.append(front);
  }
  const add = el("button", "add-drawer", "+ New drawer");
  add.title = "Add a drawer (tiroir) to the servante";
  add.onclick = () => openDrawerForm();
  cab.append(add);
}

function renderTray(touched) {
  const wrap = $("trayWrap");
  wrap.replaceChildren();
  const d = drawer(S.open);
  if (!d) {
    wrap.append(el("p", "muted", "No drawer yet — click “+ New drawer”."));
    return;
  }
  const tray = el("div", "tray");
  tray.style.setProperty("--c", d.color);
  tray.style.setProperty("--fg", textColor(d.color));
  tray.style.setProperty("--cols", d.cols);

  const head = el("div", "tray-head");
  const edit = el("button", "small", "Edit drawer");
  edit.onclick = () => openDrawerForm(d);
  const labels = el("button", "small", "Export labels…");
  labels.title = "Save the labels of this drawer (ticked fields of the details panel) as a CSV to import in DYMO";
  labels.disabled = !d.bins.size;
  labels.onclick = () => exportLabels(d);
  head.append(el("h2", null, `Tiroir ${d.id}`), el("span", null, d.name || ""), edit, labels,
    el("span", "tray-stat", `${d.bins.size} / ${d.capacity} bins used`));
  wrap.append(head);

  const need = neededBins();
  const grid = el("div", "grid");
  for (let n = 1; n <= d.capacity; n++) {
    const bac = `${d.id}${n}`;
    const ids = d.bins.get(n) || [];
    const cup = el("div", "cup" + (ids.length ? "" : " empty"));
    const nd = need.get(bac);
    if (nd) {
      cup.classList.add("needed");
      if (nd.picked === nd.lines) cup.classList.add("done");
      const b = el("span", "need", `×${nd.qty}`);
      b.title = `${nd.qty} needed for this board`;
      cup.append(b);
    }
    if (S.selected === bac) cup.classList.add("selected");
    if (ids.some((i) => touched.has(i))) cup.classList.add("moved");
    if (S.query) cup.classList.add(ids.some(matches) ? "hit" : "miss");
    cup.append(el("span", "num", bac));
    if (ids.length) {
      const r = rowById(ids[0]);
      const val = f(r, "valeur") || f(r, "mpn") || "?";
      cup.append(el("span", val.length > 7 ? "val long" : "val", val));
      cup.append(el("span", "meta", [f(r, "type"), f(r, "boitier")].filter(Boolean).join(" · ")));
      if (ids.length > 1) cup.append(el("span", "stack", `+${ids.length - 1}`));
      cup.title = `${bac}\n` + ids.map((i) => summary(rowById(i))).join("\n");
      makeDraggable(cup, () => ({ bac, ids: binIds(bac).slice() }));
      cup.addEventListener("dblclick", () => openPartForm({ row: rowById(ids[0]) }));
    } else {
      cup.title = "Double-click to add a part here";
      cup.addEventListener("dblclick", () => openPartForm({ bac }));
    }
    cup.addEventListener("click", () => {
      S.selected = bac;
      S.bomSel = groupForSelection();
      render();
      if (S.bomSel != null) document.querySelector(".bom-row.selected")?.scrollIntoView({ block: "nearest" });
    });
    makeDropTarget(cup, (src, stack) => moveTo(src, bac, stack), null, (i) => placeGroup(i, bac));
    grid.append(cup);
  }
  tray.append(grid);
  const lip = el("div", "tray-lip");
  lip.append(el("span", "lip-label", `${d.id} — ${d.name || ""}`));
  tray.append(lip);
  wrap.append(tray);
}

function summary(r) {
  return S.header.map((h, i) => (r.cells[i] ? `${h}: ${r.cells[i]}` : null)).filter(Boolean).join("   ");
}

function renderOutside(touched) {
  const list = $("outsideList");
  list.replaceChildren();
  // With an iBOM open the list starts collapsed to leave room for the BOM; click its title to toggle.
  const collapsed = S.outsideOpen === undefined ? !!S.ibom && !S.detached.has("bom") : !S.outsideOpen;
  $("outside").classList.toggle("collapsed", collapsed);
  $("outsideTitle").textContent = `${collapsed ? "▸" : "▾"} Hors servante · ${outsideLabel()} (${outsideIds().length})`;
  const key = (id) => { const r = rowById(id); return [f(r, "type"), f(r, "valeur") + f(r, "mpn")]; };
  const ids = outsideIds().sort((a, b) => {
    const [ta, va] = key(a), [tb, vb] = key(b);
    return ta.localeCompare(tb) || va.localeCompare(vb);
  });
  for (const id of ids) {
    const r = rowById(id);
    const li = el("li", "part");
    if (S.query) li.classList.add(matches(id) ? "hit" : "miss");
    if (touched.has(id)) li.classList.add("moved");
    if (S.selected === `row:${id}`) li.classList.add("selected");
    li.append(el("span", "type", f(r, "type")),
      el("span", "name", f(r, "valeur") || f(r, "mpn") || "—"),
      el("span", "pkg", f(r, "boitier")));
    if (bacOf(r) !== outsideLabel()) li.append(el("span", "where", bacOf(r)));
    li.title = summary(r);
    makeDraggable(li, () => ({ bac: bacOf(r), ids: [id] }));
    li.addEventListener("click", () => { S.selected = `row:${id}`; S.bomSel = groupForSelection(); render(); });
    li.addEventListener("dblclick", () => openPartForm({ row: r }));
    list.append(li);
  }
  if (!ids.length) list.append(el("li", "muted", "Nothing outside the servante."));
}

function renderDetails(pending) {
  const box = $("details");
  box.replaceChildren();
  let related = [];
  if (S.ibom) {
    related = S.ibom.groups.filter((g) => g.i === S.bomSel || (g.bac && g.bac === S.selected) ||
      (g.rowId != null && S.selected === `row:${g.rowId}`));
    if (related.length) {
      const sec = el("section", "board-sec");
      sec.append(el("h3", null, "On this board"));
      related.forEach((g) => sec.append(groupCard(g)));
      box.append(sec);
    }
  }
  if (!S.selected && related.length) return renderPendingList(box, pending);
  let ids = [];
  let title = "";
  if (S.selected?.startsWith("row:")) {
    const r = rowById(+S.selected.slice(4));
    if (r) { ids = [r.id]; title = bacOf(r); }
    else S.selected = null;
  } else if (S.selected) {
    ids = binIds(S.selected);
    title = `Bin ${S.selected}`;
  }
  if (!S.selected) {
    box.append(el("p", "muted", "Select a bin to see its contents. Double-click an empty bin to add a part there."));
  } else {
    box.append(el("h2", null, title));
    const baseById = new Map(S.base.map((b) => [b.id, b]));
    const onLabel = labelFields();
    for (const id of ids) {
      const r = rowById(id);
      const orig = baseById.get(id);
      const card = el("div", "card");
      if (!orig) card.append(el("span", "badge", "new"));
      const dl = el("dl");
      S.header.forEach((h, c) => {
        const v = (r.cells[c] || "").trim();
        const dt = el("dt");
        const pick = el("label", "label-pick");
        pick.title = "Include this field in “Copy label”";
        const cb = el("input");
        cb.type = "checkbox";
        cb.checked = onLabel.has(colKey(c));
        cb.onchange = () => { setLabelField(colKey(c), cb.checked); render(); };
        pick.append(cb, el("span", null, h));
        dt.append(pick);
        dl.append(dt);
        const dd = el("dd");
        if (S.columns[c] === "farnell" && v) {
          const a = el("a", null, v);
          a.href = `https://fr.farnell.com/search?st=${encodeURIComponent(v)}`;
          a.target = "_blank";
          a.rel = "noopener";
          dd.append(a);
        } else dd.textContent = v || "—";
        if (orig && r.cells[c] !== orig.cells[c]) dd.append(el("span", "was", ` (was ${orig.cells[c] || "—"})`));
        dl.append(dd);
      });
      card.append(dl);
      const acts = el("div", "card-actions");
      const cBtn = el("button", "small primary copy-label", "Copy label");
      cBtn.title = "Copy the ticked fields, one per line, to paste them in DYMO (Ctrl+C)";
      cBtn.onclick = () => copyLabel([id]);
      const eBtn = el("button", "small", "Edit");
      eBtn.onclick = () => openPartForm({ row: r });
      const dBtn = el("button", "small", "Add similar");
      dBtn.title = "New part pre-filled with these values, in the next free bin";
      dBtn.onclick = () => openPartForm({ prefill: r });
      const xBtn = el("button", "small danger", "Delete");
      xBtn.onclick = () => deletePart(id);
      acts.append(cBtn, eBtn, dBtn, xBtn);
      card.append(acts);
      if (ids.length > 1) {
        card.classList.add("draggable");
        card.title = "Drag to move only this part";
        makeDraggable(card, () => ({ bac: bacOf(r), ids: [id] }));
      }
      box.append(card);
    }
    if (!S.selected.startsWith("row:")) {
      const add = el("button", ids.length ? "small" : "primary", ids.length ? "+ Add another part to this bin" : "+ Add a part in this bin");
      add.onclick = () => openPartForm({ bac: S.selected });
      box.append(add);
    }
  }

  renderPendingList(box, pending);
}

function renderPendingList(box, pending) {
  if (pending.length) {
    const sec = el("section", "changes");
    sec.append(el("h3", null, "Unsaved changes"));
    const ul = el("ul");
    for (const c of pending) ul.append(el("li", c.kind, c.text));
    sec.append(ul);
    box.append(sec);
  }
}

// ---------- ui helpers ----------
let toastTimer;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2600);
}
function showBanner(msg, withReload) {
  const b = $("banner");
  b.replaceChildren(el("span", null, msg));
  if (withReload) {
    const btn = el("button", null, "Reload from file (discard my changes)");
    btn.onclick = () => { hideBanner(); load(); };
    b.append(btn);
  }
  b.hidden = false;
}
const hideBanner = () => ($("banner").hidden = true);

// ---------- events ----------
makeDropTarget($("outside"), (src) => moveOutside(src), null, (i) => placeGroup(i, outsideLabel()));
$("saveBtn").onclick = save;
$("undoBtn").onclick = undo;
$("addPartBtn").onclick = () => openPartForm(S.selected && !S.selected.startsWith("row:") && !binIds(S.selected).length ? { bac: S.selected } : {});
$("revertBtn").onclick = () => {
  if (confirm("Discard all unsaved changes?")) {
    S.rows = clone(S.base);
    S.history = [];
    render();
  }
};
$("search").addEventListener("input", (e) => {
  S.query = e.target.value.trim().toLowerCase();
  S.terms = searchTerms(e.target.value);
  render();
});
$("search").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || !S.query) return;
  const g = S.ibom && document.querySelector(".bom-row.hit") && S.ibom.groups.find(matchesGroup);
  if (g) return selectGroup(g.i);
  const r = S.rows.find((x) => matches(x.id) && parseBin(bacOf(x)));
  if (r) {
    S.open = parseBin(bacOf(r)).drawer;
    S.selected = normBac(bacOf(r));
    render();
  }
});
document.addEventListener("keydown", (e) => {
  if ($("modal").open) return;
  const typing = document.activeElement === $("search");
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); save(); }
  else if (mod && e.key.toLowerCase() === "z" && !typing) { e.preventDefault(); undo(); }
  else if (mod && e.key.toLowerCase() === "n") { e.preventDefault(); $("addPartBtn").click(); }
  // Ctrl+C keeps its normal meaning when some text is selected
  else if (mod && !e.shiftKey && e.key.toLowerCase() === "c" && !typing && !String(getSelection()) && selectedIds().length) {
    e.preventDefault();
    copyLabel(selectedIds());
  }
  else if (e.key === "/" && !typing) { e.preventDefault(); $("search").focus(); }
  else if (e.key === "Delete" && !typing && S.selected) {
    const ids = selectedIds();
    if (ids.length === 1) deletePart(ids[0]);
  }
  else if (e.key === "Escape") { S.selected = null; S.bomSel = null; render(); }
});
window.addEventListener("beforeunload", (e) => {
  if (pendingChanges().length) { e.preventDefault(); e.returnValue = ""; }
});

// The KiCad plugin (or anyone) edited bacs.csv while the app is open.
window.bac2bac.onCsvChanged(async (mtime) => {
  if (mtime === S.mtime) return;
  if (pendingChanges().length) {
    showBanner("bacs.csv changed on disk while you have unsaved changes.", true);
  } else {
    await load();
    toast("bacs.csv changed on disk — reloaded");
  }
});

// File › Open CSV… / Open Recent / Reload from disk (main process already confirmed discarding changes)
window.bac2bac.onReload(() => {
  S.selected = null;
  load(false);
});

// ---------- resizable columns (saved per view: normal / with iBOM) ----------
const MIN_SIDE = 220, MIN_CENTER = 320, CHROME = 40 + 32; // layout padding + two splitters
// normal: no iBOM · ibom: BOM | servante + details | PCB · ibom-nopcb: PCB in its own window
const layoutMode = () => (!S.ibom ? "normal" : S.detached.has("pcb") ? "ibom-nopcb" : "ibom");
function defaultWidths(mode) {
  const W = window.innerWidth;
  if (mode === "ibom") return { left: Math.round(W * 0.27), right: Math.round(W * 0.36) };
  if (mode === "ibom-nopcb") return { left: Math.round(W * 0.27), right: 340 };
  return { left: 300, right: 300 };
}
function savedWidths(mode) {
  try { return JSON.parse(localStorage.getItem(`servante.widths.${mode}`)) || defaultWidths(mode); }
  catch { return defaultWidths(mode); }
}
function clampWidths(w) {
  const room = window.innerWidth - CHROME - MIN_CENTER;
  let left = Math.max(MIN_SIDE, w.left), right = Math.max(MIN_SIDE, w.right);
  if (left + right > room) {
    const k = room / (left + right);
    left = Math.max(MIN_SIDE, Math.floor(left * k));
    right = Math.max(MIN_SIDE, Math.floor(right * k));
  }
  return { left, right };
}
function applyWidths(w = savedWidths(layoutMode())) {
  const c = clampWidths(w);
  $("layout").style.setProperty("--w-left", `${c.left}px`);
  $("layout").style.setProperty("--w-right", `${c.right}px`);
  return c;
}
document.querySelectorAll(".splitter").forEach((sp) => {
  sp.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const side = sp.dataset.side;
    const x0 = e.clientX;
    const w0 = clampWidths(savedWidths(layoutMode()));
    let w = w0;
    sp.classList.add("dragging");
    document.body.classList.add("resizing");
    const move = (ev) => {
      const dx = ev.clientX - x0;
      w = side === "left" ? { ...w0, left: w0.left + dx } : { ...w0, right: w0.right - dx };
      // keep the other side fixed: only the dragged column and the centre change
      const room = window.innerWidth - CHROME - MIN_CENTER;
      if (side === "left") w.left = Math.min(Math.max(MIN_SIDE, w.left), room - w.right);
      else w.right = Math.min(Math.max(MIN_SIDE, w.right), room - w.left);
      applyWidths(w);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      sp.classList.remove("dragging");
      document.body.classList.remove("resizing");
      localStorage.setItem(`servante.widths.${layoutMode()}`, JSON.stringify(w));
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  });
  sp.addEventListener("dblclick", () => {
    const mode = layoutMode();
    const w = { ...savedWidths(mode), [sp.dataset.side]: defaultWidths(mode)[sp.dataset.side] };
    localStorage.setItem(`servante.widths.${mode}`, JSON.stringify(w));
    applyWidths(w);
  });
});
window.addEventListener("resize", () => applyWidths());

// ---------- PCB view / iBOM wiring ----------
const pcbView = new PcbView($("pcbCanvas"), {
  onSelect: pcbSelect,
  onHover(k, pos) {
    const tip = $("pcbTip");
    if (k < 0 || !S.ibom || !pos) { tip.hidden = true; return; }
    tip.textContent = pcbLabel(k);
    tip.style.left = `${pos[0] + 14}px`;
    tip.style.top = `${pos[1] + 14}px`;
    tip.hidden = false;
  },
});
$("outsideTitle").onclick = () => {
  S.outsideOpen = $("outside").classList.contains("collapsed");
  render();
};
$("layerF").onclick = () => setLayer("F");
$("layerB").onclick = () => setLayer("B");
$("pcbFit").onclick = () => { pcbView.userZoomed = false; pcbView.fit(); pcbView.draw(); };
$("bomClose").onclick = () => window.bac2bac.closeIbom();
$("bomDetach").onclick = () => window.bac2bac.openPanel("bom");
$("pcbDetach").onclick = () => window.bac2bac.openPanel("pcb");
$("journalBtn").onclick = () => window.bac2bac.openPanel("journal");
window.bac2bac.onIbom(setIbomData);
setLayer("F");

window.bac2bac.openPanels().then((kinds) => kinds.forEach((k) => S.detached.add(k)));
load(false).then(async () => setIbomData(await window.bac2bac.currentIbom()));
