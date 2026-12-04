"use strict";
// Detached PCB or BOM window. All state lives in the main window: it pushes what to draw
// (window.panel.onState) and receives the clicks (window.panel.act).
const kind = new URLSearchParams(location.search).get("kind");
const $ = (id) => document.getElementById(id);
const act = (a) => window.panel.act(a);
document.body.classList.add(`panel-${kind}`);
document.querySelectorAll(".attach").forEach((b) => (b.onclick = () => window.panel.closeSelf()));

function showEmpty(empty) {
  $("empty").hidden = !empty;
  $(kind === "pcb" ? "pcbPanel" : "bomPanel").hidden = empty;
}

// ---------- PCB ----------
let labels = [];
let pcbView = null;

function showLayer(l) {
  $("layerF").classList.toggle("active", l === "F");
  $("layerB").classList.toggle("active", l === "B");
  pcbView.setLayer(l);
}

if (kind === "pcb") {
  document.title = "PCB — Bac2Bac";
  pcbView = new PcbView($("pcbCanvas"), {
    onSelect: (k) => act({ type: "pcbSelect", k }),
    onHover(k, pos) {
      const tip = $("pcbTip");
      if (k < 0 || !pos || !labels[k]) { tip.hidden = true; return; }
      tip.textContent = labels[k];
      tip.style.left = `${pos[0] + 14}px`;
      tip.style.top = `${pos[1] + 14}px`;
      tip.hidden = false;
    },
  });
  for (const l of ["F", "B"]) $(`layer${l}`).onclick = () => { showLayer(l); act({ type: "layer", layer: l }); };
  $("pcbFit").onclick = () => { pcbView.userZoomed = false; pcbView.fit(); pcbView.draw(); };
}

function renderPcb(s) {
  showEmpty(!s.hasIbom);
  if (!s.hasIbom) { pcbView.setData(null); labels = []; return; }
  document.title = `${s.title} — PCB — Bac2Bac`;
  $("pcbTitle").textContent = s.title;
  if (s.pcb) pcbView.setData(s.pcb);
  labels = s.labels || [];
  showLayer(s.layer);
  const m = s.marks || {};
  pcbView.setMarks({ highlight: new Set(m.highlight), need: new Set(m.need), picked: new Set(m.picked) });
}

// ---------- BOM ----------
let lastSel = null;
const bomAct = Object.fromEntries(["select", "toggle", "addStock", "filter", "sort"]
  .map((name) => [name, (arg) => act({ type: "bom", name, arg })]));

function renderBom(s) {
  showEmpty(!s.hasIbom);
  if (!s.hasIbom) { document.title = "BOM — Bac2Bac"; return; }
  document.title = `${s.view.title} — BOM — Bac2Bac`;
  renderBomPanel($("bomPanel"), s.view, bomAct);
  if (s.view.sel !== lastSel) {
    lastSel = s.view.sel;
    document.querySelector(".bom-row.selected")?.scrollIntoView({ block: "nearest" });
  }
}

window.panel.onState((s) => (kind === "pcb" ? renderPcb(s) : renderBom(s)));
window.panel.ready();
