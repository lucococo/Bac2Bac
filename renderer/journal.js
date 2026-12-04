"use strict";
// Journal window: reads <csv>.journal.md (written on every save), shows it newest first, and lets the user tick
// each line once it has been done in the real cabinet. Unsaved changes are pushed live by the main window.
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const KIND_LABEL = { move: "Move", swap: "Swap", add: "Add", edit: "Edit", delete: "Delete", drawer: "Drawer" };
const J = { path: "", entries: [], pending: [], drawers: new Map(), csvPath: null, done: new Set(), query: "", todo: false };

// ---------- file ----------
function parseJournal(text) {
  const entries = [];
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    let m;
    if ((m = /^## (.*)$/.exec(line))) {
      const [date, ...rest] = m[1].split(" — ");
      cur = { heading: m[1], date, title: rest.join(" — "), note: [], items: [] };
      entries.push(cur);
    } else if (!cur) continue;
    else if ((m = /^> ?(.*)$/.exec(line))) cur.note.push(m[1]);
    else if ((m = /^- \[(\w+)\] (.*)$/.exec(line))) cur.items.push({ kind: m[1], text: m[2] });
    else if ((m = /^- (.*)$/.exec(line))) cur.items.push({ kind: "", text: m[1] });
  }
  return entries;
}

const doneKey = () => `bac2bac.journal.done:${J.path}`;
function loadDone() {
  try { J.done = new Set(JSON.parse(localStorage.getItem(doneKey()) || "[]")); } catch { J.done = new Set(); }
}
function setDone(keys, on) {
  keys.forEach((k) => (on ? J.done.add(k) : J.done.delete(k)));
  localStorage.setItem(doneKey(), JSON.stringify([...J.done]));
  render();
}

async function reload() {
  const r = await window.panel.readJournal();
  const pathChanged = r.path !== J.path;
  J.path = r.path;
  J.entries = parseJournal(r.text || "");
  J.error = r.error || null;
  if (pathChanged) loadDone();
  render();
}

// ---------- drawing ----------
// Bin names (A12, B5…) of known drawers become coloured chips that show the bin in the main window.
function richText(text) {
  const span = el("span", "jl-text");
  let last = 0;
  for (const m of text.matchAll(/\b([A-Z]{1,3})(\d{1,3})\b/g)) {
    const d = J.drawers.get(m[1]);
    if (!d) continue;
    span.append(text.slice(last, m.index));
    const b = el("button", "bin-chip jl-bin", m[0]);
    b.style.setProperty("--c", d.color);
    b.style.setProperty("--fg", d.fg);
    b.title = `Show ${m[0]} in the main window${d.name ? ` (${d.name})` : ""}`;
    b.onclick = () => window.panel.act({ type: "showBin", bac: m[0] });
    span.append(b);
    last = m.index + m[0].length;
  }
  span.append(text.slice(last));
  return span;
}

function itemRow(it, key) {
  const li = el("li", `jl jl-${it.kind || "other"}`);
  if (key) {
    const cb = el("input");
    cb.type = "checkbox";
    cb.checked = J.done.has(key);
    cb.title = "Done in the real cabinet";
    cb.onchange = () => setDone([key], cb.checked);
    li.append(cb);
    if (cb.checked) li.classList.add("done");
  }
  li.append(el("span", "kind", KIND_LABEL[it.kind] || it.kind || "—"), richText(it.text));
  return li;
}

const matchesQuery = (e, it) => !J.query ||
  J.query.split(/\s+/).every((t) => `${e?.heading || ""} ${(e?.note || []).join(" ")} ${it.text}`.toLowerCase().includes(t));

function renderPending() {
  const box = $("jPending");
  box.replaceChildren();
  if (!J.pending.length) return;
  const card = el("article", "jentry pending");
  const h = el("div", "jentry-head");
  h.append(el("b", null, "Not saved yet"), el("span", "muted", `${J.pending.length} line(s) — they will be added here when you click Save in the main window`));
  card.append(h);
  const ul = el("ul", "jitems");
  J.pending.filter((it) => matchesQuery(null, it)).forEach((it) => ul.append(itemRow(it, null)));
  card.append(ul);
  box.append(card);
}

function render() {
  $("jPath").textContent = J.path;
  $("jPath").title = J.path;
  renderPending();
  const box = $("jEntries");
  box.replaceChildren();
  if (J.error) box.append(el("p", "form-error", `Could not read the journal: ${J.error}`));
  if (!J.entries.length) {
    box.append(el("p", "muted", "Nothing saved yet with Bac2Bac for this CSV. The first Save will create the journal."));
    return;
  }
  let lastDay = null, shown = 0;
  // Same heading twice (two saves in the same second) still gets distinct keys.
  const seen = new Map();
  const keyed = J.entries.map((e) => {
    const n = seen.get(e.heading) || 0;
    seen.set(e.heading, n + 1);
    return { e, keys: e.items.map((_, i) => `${e.heading}#${n}#${i}`) };
  });
  for (const { e, keys } of keyed.reverse()) {
    const todo = keys.filter((k) => !J.done.has(k));
    let rows = e.items.map((it, i) => ({ it, key: keys[i] })).filter(({ it }) => matchesQuery(e, it));
    if (J.todo) rows = rows.filter(({ key }) => !J.done.has(key));
    if (!rows.length) continue;
    const day = e.date.slice(0, 10);
    if (day !== lastDay) { box.append(el("h2", "jday", day)); lastDay = day; }
    const card = el("article", "jentry" + (todo.length ? "" : " complete"));
    const h = el("div", "jentry-head");
    h.append(el("b", null, e.date.slice(11) || e.date), el("span", null, e.title));
    const prog = el("span", "jprog", todo.length ? `${keys.length - todo.length}/${keys.length} done` : "✓ all done");
    h.append(prog);
    if (todo.length) {
      const all = el("button", "small", "Mark all done");
      all.onclick = () => setDone(keys, true);
      h.append(all);
    }
    card.append(h);
    if (e.note.length) card.append(el("p", "jnote", e.note.join("\n")));
    const ul = el("ul", "jitems");
    rows.forEach(({ it, key }) => ul.append(itemRow(it, key)));
    card.append(ul);
    box.append(card);
    shown++;
  }
  if (!shown) box.append(el("p", "muted", J.todo ? "Nothing left to do. 🎉" : "No match."));
}

// ---------- events ----------
$("jSearch").addEventListener("input", (e) => { J.query = e.target.value.trim().toLowerCase(); render(); });
$("jTodo").onchange = (e) => { J.todo = e.target.checked; render(); };
$("jOpen").onclick = () => window.panel.openJournalFile();
window.panel.onJournalUpdated(reload);
window.panel.onState((s) => {
  J.pending = s.pending || [];
  J.drawers = new Map((s.drawers || []).map((d) => [d.id, d]));
  if (s.csvPath !== J.csvPath) { J.csvPath = s.csvPath; reload(); } // another CSV was opened
  else render();
});
window.panel.ready();
reload();
