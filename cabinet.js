// The cabinet setup (drawers, and what is kept outside of them) is in <csv name>.cabinet.json, next to the CSV:
// everyone who opens the same bacs.csv sees the same cabinet, and the KiCad plugin reads it too (cabinet.py).
// No Electron here, so that it can be tested with `npm test`.
const fs = require("fs");
const path = require("path");

const cabinetPath = (csv) => path.join(path.dirname(csv), `${path.basename(csv).replace(/\.csv$/i, "")}.cabinet.json`);

// Keeps only what belongs to the cabinet; throws if it is not usable.
function checkCabinet(c) {
  const fail = (what) => { throw new Error(`invalid ${what}`); };
  if (!c || typeof c !== "object" || !Array.isArray(c.drawers)) fail("cabinet setup (no list of drawers)");
  const size = (n) => Number.isInteger(n) && n >= 1 && n <= 30;
  const drawers = c.drawers.map((d) => {
    if (!d || typeof d.id !== "string" || !/^[A-Z]+$/.test(d.id)) fail(`drawer letter: ${JSON.stringify(d?.id)}`);
    if (!size(d.rows) || !size(d.cols)) fail(`size of drawer ${d.id} (rows and cols must be 1 to 30)`);
    return { id: d.id, name: String(d.name || ""), color: String(d.color || "#b7bcc4"), rows: d.rows, cols: d.cols };
  });
  if (new Set(drawers.map((d) => d.id)).size !== drawers.length) fail("cabinet setup (same drawer letter twice)");
  const outsideTypes = c.outsideTypes ?? ["J"];
  if (!Array.isArray(outsideTypes) || !outsideTypes.every((t) => typeof t === "string")) fail("outsideTypes");
  return { outsideLabel: String(c.outsideLabel || "BOARD").trim().toUpperCase(), outsideTypes, drawers };
}

// The setup of this CSV, or null if there is none yet. Throws if the file cannot be used.
function readCabinet(csv) {
  const p = cabinetPath(csv);
  if (!fs.existsSync(p)) return null;
  try {
    return checkCabinet(JSON.parse(fs.readFileSync(p, "utf8").replace(/^\ufeff/, "")));
  } catch (err) {
    throw new Error(`Could not read ${p}: ${err.message}`);
  }
}

function writeCabinet(csv, cabinet) {
  const p = cabinetPath(csv);
  const tmp = path.join(path.dirname(p), `.${path.basename(p)}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(checkCabinet(cabinet), null, 2) + "\n", "utf8");
  fs.renameSync(tmp, p);
}

module.exports = { cabinetPath, checkCabinet, readCabinet, writeCabinet };
