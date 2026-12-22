const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../renderer/matching");
const cases = require("./matching_cases.json"); // same file as tests/matching_cases.json in the KiCad plugin

for (const [text, type, number, written] of cases.values) {
  test(`value ${text} (${type})`, () => {
    const v = M.parseValue(text);
    if (number === null) assert.equal(v, null);
    else assert.ok(v !== null && Math.abs(v - number) <= 1e-9 * number, `${v}`);
    assert.equal(M.formatValue(text, type), written);
  });
}

for (const [footprint, pkg] of cases.packages) {
  test(`package ${footprint}`, () => assert.equal(M.normalizePackage(footprint), pkg));
}

const VIA = { mpn: "MPN", farnell: "Farnell code" };
const index = M.createIndex(cases.stock, cases.outsideTypes);
for (const c of cases.parts) {
  test(`part: ${c.name}`, () => {
    const r = index.find({ type: c.ref, value: c.value, footprint: c.footprint, mpn: c.mpn, farnell: c.farnell });
    assert.deepEqual(r.rows.map((x) => x.bac), c.bins, r.alerts.join("; "));
    assert.equal(r.outside, !!c.outside);
    if (c.via === "value") assert.match(r.via, /^value/);
    else assert.equal(r.via, c.via && VIA[c.via]);
  });
}

test("the reason a code or a bin was refused is reported", () => {
  const find = (value, mpn) => index.find({ type: "R", value, footprint: "R_0603_1608Metric", mpn }).alerts;
  assert.deepEqual(find("4k7", "RES-10K"), ["MPN RES-10K ignored: value 4k7 ≠ 10k (bin A1)"]);
  assert.deepEqual(find("4k7 0.1%"), ["bin A2 excluded: tolerance 1% > 0.1%"]);
});
