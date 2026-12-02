"use strict";
// Canvas renderer for InteractiveHtmlBom pcbdata (board outline, silkscreen, pads).
// Coordinates in pcbdata are millimetres, y pointing down. The back side is drawn mirrored.

const deg2rad = (d) => (d * Math.PI) / 180;

const PCB_COLORS = {
  background: "#e4e8ee",
  board: "#245a3c",
  edge: "#d9e2dc",
  silk: "rgba(240, 244, 240, .85)",
  pad: "#c9a646",
  padOther: "rgba(201, 166, 70, .35)",
  hole: "#14301f",
  hl: "#ff5a4f",
  hlFill: "rgba(255, 90, 79, .35)",
  needFill: "rgba(120, 200, 255, .22)",
  needStroke: "rgba(140, 210, 255, .8)",
  picked: "rgba(130, 230, 140, .4)",
  hover: "#ffffff",
};

class PcbView {
  constructor(canvas, { onSelect, onHover } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.onSelect = onSelect || (() => {});
    this.onHover = onHover || (() => {});
    this.pcb = null;
    this.layer = "F";
    this.highlight = new Set(); // footprint indices, strong highlight
    this.need = new Set();      // footprint indices, soft highlight (needed / in selected bin)
    this.picked = new Set();    // footprint indices already picked
    this.hover = -1;
    this.view = null;           // {s, ox, oy}
    this.userZoomed = false;
    this.boardPath = null;

    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    canvas.addEventListener("wheel", (e) => this.onWheel(e), { passive: false });
    canvas.addEventListener("mousedown", (e) => this.onDown(e));
    canvas.addEventListener("mousemove", (e) => this.onMove(e));
    canvas.addEventListener("mouseleave", () => this.setHover(-1, null));
    canvas.addEventListener("dblclick", () => { this.userZoomed = false; this.fit(); this.draw(); });
  }

  setData(pcb) {
    this.pcb = pcb;
    this.boardPath = pcb ? buildBoardPath(pcb.edges) : null;
    this.userZoomed = false;
    this.hover = -1;
    this.resize();
  }

  setLayer(layer) {
    if (layer === this.layer) return;
    this.layer = layer;
    this.userZoomed = false;
    this.fit();
    this.draw();
  }

  setMarks({ highlight, need, picked }) {
    this.highlight = highlight || new Set();
    this.need = need || new Set();
    this.picked = picked || new Set();
    this.draw();
  }

  // ---------- geometry ----------
  resize() {
    const r = this.canvas.parentElement.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    this.canvas.style.width = `${r.width}px`;
    this.canvas.style.height = `${r.height}px`;
    if (!this.userZoomed || !this.view) this.fit();
    this.draw();
  }

  fit() {
    if (!this.pcb) return;
    const b = this.pcb.edges_bbox;
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
    const pad = 24;
    const bw = Math.max(b.maxx - b.minx, 1), bh = Math.max(b.maxy - b.miny, 1);
    const s = Math.min((W - 2 * pad) / bw, (H - 2 * pad) / bh);
    const cx = (b.minx + b.maxx) / 2, cy = (b.miny + b.maxy) / 2;
    const sx = this.layer === "B" ? -s : s;
    this.view = { s, ox: W / 2 - sx * cx, oy: H / 2 - s * cy };
  }

  get sx() { return this.layer === "B" ? -this.view.s : this.view.s; }

  toBoard(px, py) {
    return [(px - this.view.ox) / this.sx, (py - this.view.oy) / this.view.s];
  }

  eventPos(e) {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  hitTest(px, py) {
    if (!this.pcb) return -1;
    const [x, y] = this.toBoard(px, py);
    let best = -1, bestArea = Infinity;
    this.pcb.footprints.forEach((fp, i) => {
      if (fp.layer !== this.layer) return;
      const bb = fp.bbox;
      const a = deg2rad(bb.angle);
      const dx = x - bb.pos[0], dy = y - bb.pos[1];
      const u = dx * Math.cos(a) - dy * Math.sin(a) - bb.relpos[0];
      const v = dx * Math.sin(a) + dy * Math.cos(a) - bb.relpos[1];
      if (u >= 0 && v >= 0 && u <= bb.size[0] && v <= bb.size[1]) {
        const area = bb.size[0] * bb.size[1];
        if (area < bestArea) { best = i; bestArea = area; } // smallest wins (parts inside connectors)
      }
    });
    return best;
  }

  // ---------- interaction ----------
  onWheel(e) {
    if (!this.view) return;
    e.preventDefault();
    const [mx, my] = this.eventPos(e);
    const k = Math.exp(-e.deltaY * 0.0015);
    this.view.s *= k;
    this.view.ox = mx + (this.view.ox - mx) * k;
    this.view.oy = my + (this.view.oy - my) * k;
    this.userZoomed = true;
    this.draw();
  }

  onDown(e) {
    if (!this.view || e.button !== 0) return;
    const start = this.eventPos(e);
    const o = { ox: this.view.ox, oy: this.view.oy };
    let moved = false;
    const move = (ev) => {
      const [x, y] = this.eventPos(ev);
      if (Math.abs(x - start[0]) + Math.abs(y - start[1]) > 4) moved = true;
      if (!moved) return;
      this.view.ox = o.ox + x - start[0];
      this.view.oy = o.oy + y - start[1];
      this.userZoomed = true;
      this.canvas.classList.add("panning");
      this.draw();
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      this.canvas.classList.remove("panning");
      if (!moved) this.onSelect(this.hitTest(...start));
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  onMove(e) {
    if (!this.view) return;
    const [x, y] = this.eventPos(e);
    this.setHover(this.hitTest(x, y), [x, y]);
  }

  setHover(i, pos) {
    const changed = i !== this.hover;
    this.hover = i;
    this.onHover(i, pos);
    if (changed) this.draw();
  }

  // ---------- drawing ----------
  draw() {
    const ctx = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = PCB_COLORS.background;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    if (!this.pcb || !this.view) return;
    const { s, ox, oy } = this.view;
    ctx.setTransform(dpr * this.sx, 0, 0, dpr * s, dpr * ox, dpr * oy);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const px = 1 / s; // one screen pixel in mm

    // board
    if (this.boardPath) {
      ctx.fillStyle = PCB_COLORS.board;
      ctx.fill(this.boardPath, "evenodd");
    }
    ctx.strokeStyle = PCB_COLORS.edge;
    for (const e of this.pcb.edges) drawShape(ctx, e, PCB_COLORS.edge, Math.max(e.width || 0.1, 1.5 * px));

    // silkscreen of the visible side
    const silk = this.pcb.drawings?.silkscreen?.[this.layer] || [];
    for (const d of silk) drawShape(ctx, d, PCB_COLORS.silk, Math.max(d.width || d.thickness || 0.12, 0.8 * px));

    // footprints
    const fps = this.pcb.footprints;
    fps.forEach((fp, i) => {
      if (this.need.has(i) && fp.layer === this.layer) drawBBox(ctx, fp.bbox, PCB_COLORS.needFill, PCB_COLORS.needStroke, px);
      if (this.picked.has(i) && fp.layer === this.layer) drawBBox(ctx, fp.bbox, PCB_COLORS.picked, null, px);
    });
    fps.forEach((fp, i) => {
      const hl = this.highlight.has(i);
      for (const pad of fp.pads) {
        const onSide = pad.layers.includes(this.layer);
        if (!onSide && pad.type !== "th") continue;
        drawPad(ctx, pad, hl ? PCB_COLORS.hl : onSide ? PCB_COLORS.pad : PCB_COLORS.padOther);
      }
    });
    fps.forEach((fp, i) => {
      if (this.highlight.has(i)) drawBBox(ctx, fp.bbox, PCB_COLORS.hlFill, PCB_COLORS.hl, px, 2);
    });
    if (this.hover >= 0) drawBBox(ctx, fps[this.hover].bbox, null, PCB_COLORS.hover, px, 1.5);
  }
}

// ---------- shape helpers ----------
function drawShape(ctx, d, color, width) {
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = width;
  if (d.svgpath) {
    ctx.stroke(new Path2D(d.svgpath));
    return;
  }
  switch (d.type) {
    case "segment":
      ctx.beginPath();
      ctx.moveTo(...d.start);
      ctx.lineTo(...d.end);
      ctx.stroke();
      return;
    case "rect":
      ctx.beginPath();
      ctx.rect(d.start[0], d.start[1], d.end[0] - d.start[0], d.end[1] - d.start[1]);
      d.filled ? ctx.fill() : ctx.stroke();
      return;
    case "circle":
      ctx.beginPath();
      ctx.arc(...d.start, d.radius, 0, 2 * Math.PI);
      d.filled ? ctx.fill() : ctx.stroke();
      return;
    case "arc":
      ctx.beginPath();
      ctx.arc(...d.start, d.radius, deg2rad(d.startangle), deg2rad(d.endangle));
      ctx.stroke();
      return;
    case "curve":
      ctx.beginPath();
      ctx.moveTo(...d.start);
      ctx.bezierCurveTo(...d.cpa, ...d.cpb, ...d.end);
      ctx.stroke();
      return;
    case "polygon":
    case undefined:
      if (!d.polygons) return;
      ctx.save();
      if (d.pos) ctx.translate(...d.pos);
      if (d.angle) ctx.rotate(deg2rad(-d.angle));
      ctx.fill(polygonsPath(d.polygons));
      ctx.restore();
  }
}

function polygonsPath(polygons) {
  const p = new Path2D();
  for (const poly of polygons) {
    poly.forEach((pt, k) => (k ? p.lineTo(...pt) : p.moveTo(...pt)));
    p.closePath();
  }
  return p;
}

function roundRect(path, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  const x = -w / 2, y = -h / 2;
  path.moveTo(x + r, y);
  path.arcTo(x + w, y, x + w, y + h, r);
  path.arcTo(x + w, y + h, x, y + h, r);
  path.arcTo(x, y + h, x, y, r);
  path.arcTo(x, y, x + w, y, r);
  path.closePath();
}

function drawPad(ctx, pad, color) {
  ctx.save();
  ctx.translate(...pad.pos);
  ctx.rotate(deg2rad(-pad.angle || 0));
  const [w, h] = pad.size;
  const p = new Path2D();
  if (pad.shape === "custom" && pad.polygons) {
    p.addPath(polygonsPath(pad.polygons));
  } else {
    const off = pad.offset || [0, 0];
    const q = new Path2D();
    if (pad.shape === "circle") q.arc(0, 0, w / 2, 0, 2 * Math.PI);
    else if (pad.shape === "oval") roundRect(q, w, h, Math.min(w, h) / 2);
    else if (pad.shape === "roundrect" || pad.shape === "chamfrect") roundRect(q, w, h, pad.radius || 0);
    else q.rect(-w / 2, -h / 2, w, h);
    p.addPath(q, new DOMMatrix().translate(off[0], off[1]));
  }
  ctx.fillStyle = color;
  ctx.fill(p);
  if (pad.type === "th" && pad.drillsize) {
    const [dw, dh] = pad.drillsize;
    const hole = new Path2D();
    if (pad.drillshape === "oblong") roundRect(hole, dw, dh, Math.min(dw, dh) / 2);
    else hole.arc(0, 0, dw / 2, 0, 2 * Math.PI);
    ctx.fillStyle = PCB_COLORS.hole;
    ctx.fill(hole);
  }
  ctx.restore();
}

function drawBBox(ctx, bb, fill, stroke, px, strokePx = 1) {
  ctx.save();
  ctx.translate(...bb.pos);
  ctx.rotate(deg2rad(-bb.angle));
  ctx.translate(...bb.relpos);
  if (fill) { ctx.fillStyle = fill; ctx.fillRect(0, 0, ...bb.size); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = strokePx * px; ctx.strokeRect(0, 0, ...bb.size); }
  ctx.restore();
}

// Chain the Edge.Cuts segments/arcs into closed outlines so the board can be filled.
function buildBoardPath(edges) {
  const TOL = 0.02;
  const near = (a, b) => Math.abs(a[0] - b[0]) < TOL && Math.abs(a[1] - b[1]) < TOL;
  const path = new Path2D();
  const pieces = [];
  let any = false;
  for (const e of edges) {
    if (e.type === "segment") pieces.push({ e, a: e.start, b: e.end });
    else if (e.type === "arc") {
      const a0 = deg2rad(e.startangle), a1 = deg2rad(e.endangle);
      pieces.push({
        e,
        a: [e.start[0] + e.radius * Math.cos(a0), e.start[1] + e.radius * Math.sin(a0)],
        b: [e.start[0] + e.radius * Math.cos(a1), e.start[1] + e.radius * Math.sin(a1)],
      });
    } else if (e.type === "circle") {
      path.moveTo(e.start[0] + e.radius, e.start[1]);
      path.arc(...e.start, e.radius, 0, 2 * Math.PI);
      path.closePath();
      any = true;
    } else if (e.type === "rect") {
      path.rect(e.start[0], e.start[1], e.end[0] - e.start[0], e.end[1] - e.start[1]);
      any = true;
    } else if (e.type === "polygon" && e.polygons) {
      path.addPath(polygonsPath(e.polygons), new DOMMatrix().translate(...(e.pos || [0, 0])).rotate(-(e.angle || 0)));
      any = true;
    }
  }
  const add = (p, reversed, first) => {
    const { e } = p;
    const start = reversed ? p.b : p.a;
    if (first) path.moveTo(...start);
    if (e.type === "segment") path.lineTo(...(reversed ? p.a : p.b));
    else path.arc(...e.start, e.radius, deg2rad(reversed ? e.endangle : e.startangle), deg2rad(reversed ? e.startangle : e.endangle), reversed);
  };
  const left = new Set(pieces.keys());
  while (left.size) {
    const i0 = left.values().next().value;
    left.delete(i0);
    const first = pieces[i0];
    add(first, false, true);
    const startPt = first.a;
    let end = first.b;
    let guard = pieces.length;
    while (!near(end, startPt) && guard--) {
      let found = false;
      for (const j of left) {
        const p = pieces[j];
        if (near(p.a, end)) { add(p, false); end = p.b; }
        else if (near(p.b, end)) { add(p, true); end = p.a; }
        else continue;
        left.delete(j);
        found = true;
        break;
      }
      if (!found) break;
    }
    path.closePath();
    any = true;
  }
  return any ? path : null;
}

window.PcbView = PcbView;
