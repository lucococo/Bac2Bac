const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parseStock, formatStock } = require("../csv");

const H = "bac,type,valeur,boitier,mpn,farnell";
const read = (text, enc = "utf8") => parseStock(Buffer.from(text, enc));
const keep = (s) => s.rows.map((_, i) => i);
const resave = (s) => formatStock(s, s.rows, keep(s));

test("a file saved without changes keeps its bytes", () => {
  const files = {
    comma: `${H}\nA1,R,10k,0603,,\n`,
    crlf: `${H}\r\nA1,R,10k,0603,,\r\n`,
    semicolon: "bac;type;valeur;boitier;mpn;farnell\r\nA1;R;10k;0603;;\r\n",
    english: "bin,type,value,package,mpn,farnell,voltage\nBOARD,J,USB_C,,,,\n",
    tab: "bac\ttype\tvaleur\nA1\tR\t10k\n",
    "decimal comma": "bac;type;valeur;tolerance\nA1;R;10k;0,1%\n",
    "UTF-8 with BOM": `\ufeff${H}\nA1,U,Réf µ,SOIC-8,,\n`,
    "short and long lines": `${H},tension\nCARTE,J,USB_C\nA1,R,10k,0603,,,,note\n`,
    "comments and lines without a bin": `${H}\n# drawer A, resistors\nA1,R,10k,0603,,\n,R,1k,0603,,\nA2,R,1k,0603,,\n# end\n`,
  };
  for (const [name, text] of Object.entries(files)) {
    const buf = Buffer.from(text, "utf8");
    assert.deepEqual(resave(parseStock(buf)), buf, name);
  }
  const cp1252 = Buffer.from(`${H}\nE1,U,R\xe9f \xb5C 5\x80,SOIC-8,,\n`, "latin1");
  assert.equal(parseStock(cp1252).rows[0][2], "Réf µC 5€");
  assert.deepEqual(resave(parseStock(cp1252)), cp1252);
});

test("the example file is read and written back as is", () => {
  const buf = fs.readFileSync(path.join(__dirname, "..", "bacs_example.csv"));
  assert.ok(parseStock(buf).rows.length > 0);
  assert.deepEqual(resave(parseStock(buf)), buf);
});

test("column names ignore case, accents and spaces", () => {
  const s = read("Bac;Type;Valeur; Boîtier ;MPN;Tolérance\nA1;R;10k;0603;;1%\n");
  assert.deepEqual(s.columns, ["bin", "type", "value", "package", "mpn", "tolerance"]);
  assert.equal(s.header[3], " Boîtier ");
});

test("French and English column names give the same columns", () => {
  const en = read("Bin,Type,Value,Package,MPN,Farnell,Voltage,Tolerance,Technology,Power\nA1,R,10k,0603,,,,1%,,\n");
  const fr = read("bac,type,valeur,boitier,mpn,farnell,tension,tolerance,technologie,puissance\nA1,R,10k,0603,,,,1%,,\n");
  assert.deepEqual(en.columns, fr.columns);
  assert.deepEqual([en.french, fr.french], [false, true]);
});

test("in a file with a column under both names, the French one counts", () => {
  const s = read("bac,type,valeur,value\nA1,R,10k,2 EUR\n");
  assert.deepEqual(s.columns, ["bin", "type", "value", ""]);
});

test("comments and lines without a bin are not parts, and keep their place", () => {
  const s = read(`${H}\n# A\nA1,R,10k,0603,,\n,R,1k,0603,,\nA2,R,1k,0603,,\n# end\n`);
  assert.deepEqual(s.rows.map((r) => r[0]), ["A1", "A2"]);
  // A1 deleted, A2 moved, one part added
  const out = formatStock(s, [["B7", "R", "1k", "0603", "", ""], ["C1", "L", "10u", "0805", "", ""]], [1, null]);
  assert.equal(out.toString(), `${H}\n# A\n,R,1k,0603,,\nB7,R,1k,0603,,\n# end\nC1,L,10u,0805,,\n`);
});

test("a double quote inside a field is a plain character", () => {
  assert.deepEqual(read(`${H}\nA1,X,strip 5",,,\nA2,X,"a ""b"", c",,,\n`).rows.map((r) => r[2]), ['strip 5"', 'a "b", c']);
});

test("a character that Windows-1252 lacks switches the file to UTF-8 with BOM", () => {
  const s = parseStock(Buffer.from(`${H}\nE1,U,R\xe9f,SOIC-8,,\n`, "latin1"));
  const out = formatStock(s, [...s.rows, ["A1", "R", "10Ω", "0603", "", ""]], [0, null]);
  assert.equal(out.toString("utf8"), `\ufeff${H}\nE1,U,Réf,SOIC-8,,\nA1,R,10Ω,0603,,\n`);
});

test("a file without a bin column is refused, an empty one gets the default columns", () => {
  assert.throws(() => read("name,qty\nfoo,1\n"), /No "bin"/);
  const empty = read("");
  assert.deepEqual(empty.columns, ["bin", "type", "value", "package", "mpn", "farnell", "voltage", "tolerance", "technology", "power"]);
  assert.deepEqual([empty.header, empty.french], [empty.columns, false]);
});
