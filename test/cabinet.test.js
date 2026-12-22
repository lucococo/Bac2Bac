const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { cabinetPath, readCabinet, writeCabinet } = require("../cabinet");

const csv = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bac2bac-")), "Bacs.CSV");
const drawer = { id: "A", name: "Resistors", color: "#ffffff", rows: 6, cols: 7 };

test("the setup is next to the CSV, and only holds the cabinet", () => {
  assert.equal(path.basename(cabinetPath(csv)), "Bacs.cabinet.json");
  assert.equal(readCabinet(csv), null);
  writeCabinet(csv, { csv: "C:\\private\\bacs.csv", recent: ["x"], outsideLabel: "Carte", drawers: [drawer] });
  assert.deepEqual(readCabinet(csv), { outsideLabel: "CARTE", outsideTypes: ["J"], drawers: [drawer] });
  assert.ok(!fs.readFileSync(cabinetPath(csv), "utf8").includes("private"));
});

test("an unusable setup is refused with the reason", () => {
  for (const [text, reason] of [["{", /Could not read/], ["{}", /no list of drawers/],
    [JSON.stringify({ drawers: [{ ...drawer, rows: 0 }] }), /size of drawer A/], [JSON.stringify({ drawers: [drawer, drawer] }), /twice/]]) {
    fs.writeFileSync(cabinetPath(csv), text);
    assert.throws(() => readCabinet(csv), reason);
  }
});
