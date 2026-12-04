"use strict";
// BOM panel, drawn from a plain "view" object computed by the main window (bomView() in app.js),
// so the main window and a detached BOM window draw it the same way.
//   view = { title, path, stats, filter, sort, sel, rows: [{ i, status, chip, value, pkg, stale, refs, tip,
//            qty, picked, selected, hit }] }
//   act  = { select(i), toggle(i), addStock(i), filter(k), sort(v) }

function bomEl(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// chip = { text, cls, color, fg }
function bomChip(chip) {
  const s = bomEl("span", `bin-chip ${chip.cls || ""}`.trim(), chip.text);
  if (chip.color) {
    s.style.setProperty("--c", chip.color);
    s.style.setProperty("--fg", chip.fg);
  }
  return s;
}

function renderBomPanel(root, v, act) {
  const q = (name) => root.querySelector(`[data-bom="${name}"]`);
  q("title").textContent = v.title;
  q("title").title = v.path;
  q("stats").textContent = v.stats;

  const seg = q("filter");
  seg.replaceChildren();
  for (const [k, label] of [["all", "All"], ["stock", "In servante"], ["other", "Not in servante"]]) {
    const b = bomEl("button", v.filter === k ? "active" : "", label);
    b.onclick = () => act.filter(k);
    seg.append(b);
  }
  const sort = q("sort");
  sort.value = v.sort;
  sort.onchange = () => act.sort(sort.value);

  const ul = q("list");
  ul.replaceChildren();
  for (const r of v.rows) {
    const li = bomEl("li", `bom-row ${r.status}`);
    if (r.selected) li.classList.add("selected");
    if (r.picked) li.classList.add("picked");
    if (r.hit != null) li.classList.add(r.hit ? "hit" : "miss");
    const cb = bomEl("input");
    cb.type = "checkbox";
    cb.checked = r.picked;
    cb.title = "Picked";
    cb.addEventListener("click", (e) => { e.stopPropagation(); act.toggle(r.i); });
    const main = bomEl("div", "bom-main");
    const line1 = bomEl("div", "bom-line1");
    line1.append(bomEl("b", null, r.value), bomEl("span", "pkg", r.pkg));
    if (r.stale) {
      const w = bomEl("span", "stale", "⚠");
      w.title = r.stale;
      line1.append(w);
    }
    main.append(line1, bomEl("div", "bom-refs", r.refs));
    main.title = r.tip;
    const side = bomEl("div", "bom-side");
    side.append(bomEl("span", "qty", `×${r.qty}`));
    if (r.status === "missing") {
      const add = bomEl("button", "small", "+ Stock");
      add.title = "Add this part to bacs.csv";
      add.addEventListener("click", (e) => { e.stopPropagation(); act.addStock(r.i); });
      side.append(add);
    }
    li.append(cb, bomChip(r.chip), main, side);
    if (r.status === "missing") {
      // Not in bacs.csv yet: drag it onto a bin, a drawer front or the outside list to add it.
      li.draggable = true;
      li.title = "Drag onto a bin (or a drawer front) to add it to the servante";
      li.addEventListener("dragstart", (e) => {
        e.dataTransfer.effectAllowed = "copyMove";
        e.dataTransfer.setData("application/x-bac2bac-group", String(r.i));
        e.dataTransfer.setData("text/plain", r.value);
        li.classList.add("dragging");
      });
      li.addEventListener("dragend", () => li.classList.remove("dragging"));
    }
    li.addEventListener("click", () => act.select(r.i));
    ul.append(li);
  }
  if (!v.rows.length) ul.append(bomEl("li", "muted bom-empty", "Nothing here."));
}
